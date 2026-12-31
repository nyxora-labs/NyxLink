import { isGuildAdmissionRejection } from '../backends/NodeLinkAdmission';
import { HttpError } from '../errors/HttpError';
import { CircuitOpenError } from '../errors/CircuitOpenError';

export type CircuitBreakerOptions = { failureThreshold?: number; windowMs?: number; cooldownMs?: number };
export type CircuitState = 'closed' | 'open' | 'half-open';

class NodeRequestCancelledError extends Error {
    public readonly code = 'NODE_REQUEST_CANCELLED';
    constructor() { super('Node request context changed (session changed or connection replaced)'); this.name = 'NodeRequestCancelledError'; }
}

/** Per-node, bounded state. Requests from an older generation cannot close a newer circuit. */
export class NodeCircuitBreaker {
    public readonly enabled: boolean;
    private readonly options: Required<CircuitBreakerOptions>;
    private status: CircuitState = 'closed';
    private generation = 0;
    private contextGeneration = 0;
    private failures = 0;
    private windowStart = 0;
    private nextProbe = 0;
    private probing = false;

    constructor(options?: CircuitBreakerOptions | false) {
        if (options !== undefined && options !== false && (!options || typeof options !== 'object' || Array.isArray(options))) {
            throw new TypeError('Invalid circuit breaker options');
        }
        this.enabled = options !== undefined && options !== false;
        const { failureThreshold = 3, windowMs = 30000, cooldownMs = 30000 } = options || {};
        this.options = { failureThreshold, windowMs, cooldownMs };
        for (const [name, value] of Object.entries(this.options)) {
            const maximum = name === 'failureThreshold' ? 100 : 3600000;
            if (!Number.isInteger(value) || value < 1 || value > maximum) throw new TypeError(`Invalid circuit breaker ${name}`);
        }
    }

    public get state(): CircuitState { return this.status; }
    public get retryAt(): number { return this.nextProbe; }

    private serverDelay(error: unknown): number | undefined {
        return error instanceof HttpError && !isGuildAdmissionRejection(error) && [429, 503].includes(error.statusCode) ? error.retryAfterMs : undefined;
    }

    private open(error?: unknown): void {
        this.status = 'open';
        this.nextProbe = Math.max(this.nextProbe, Date.now() + Math.max(this.options.cooldownMs, this.serverDelay(error) ?? 0));
        this.generation++;
    }

    private failure(error: unknown): boolean {
        if (error instanceof HttpError) return error.retryable && !isGuildAdmissionRejection(error);
        const code = (error as NodeJS.ErrnoException)?.code;
        return ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code ?? '');
    }

    /** Detach pending network operations without admitting a reconnect retry storm.
     * An open circuit retains its deadline; a detached probe releases its slot.
     */
    public invalidateContext(): void {
        this.contextGeneration++;
        this.generation++;
        this.probing = false;
        this.failures = 0;
        this.windowStart = 0;
        if (this.status === 'half-open') this.status = 'open';
    }

    public run<T>(operation: () => Promise<T>): Promise<T>;
    public run<T>(operation: () => Promise<T>, isCurrent: () => boolean): Promise<T>;
    public async run<T>(operation: () => Promise<T>, isCurrent: () => boolean = () => true): Promise<T> {
        const context = this.contextGeneration;
        const current = () => context === this.contextGeneration && isCurrent();
        if (!current()) throw new NodeRequestCancelledError();
        if (!this.enabled) {
            try {
                const result = await operation();
                if (!current()) throw new NodeRequestCancelledError();
                return result;
            } catch (error) {
                if (!current()) throw new NodeRequestCancelledError();
                throw error;
            }
        }
        if (this.probing || this.status === 'open' && Date.now() < this.nextProbe) {
            throw new CircuitOpenError(this.nextProbe);
        }
        if (this.status === 'open') {
            this.status = 'half-open';
            this.probing = true;
            this.generation++;
        }
        const probe = this.probing;
        const generation = this.generation;
        try {
            const result = await operation();
            if (!current()) throw new NodeRequestCancelledError();
            if (generation === this.generation) {
                if (this.status === 'half-open') { this.status = 'closed'; this.generation++; }
                this.failures = 0;
                this.nextProbe = 0;
            }
            return result;
        } catch (error) {
            if (!current()) {
                // A stale probe cannot close or extend the current outage. If its
                // connection has not already detached it, release the probe slot.
                if (context === this.contextGeneration && generation === this.generation && this.status === 'half-open') {
                    this.status = 'open';
                    this.generation++;
                }
                throw new NodeRequestCancelledError();
            }
            if (generation === this.generation) {
                if (this.status === 'half-open') {
                    const cancelled = (error as Error)?.name === 'AbortError' ||
                        (error as NodeJS.ErrnoException)?.code === 'ABORT_ERR';
                    if (cancelled || isGuildAdmissionRejection(error)) {
                        // Cancellation or a confirmed guild-only rejection does not
                        // establish node health. Release the probe without extending cooldown.
                        this.status = 'open';
                        this.generation++;
                    } else this.open(error);
                } else if (this.failure(error)) {
                    if (this.serverDelay(error) !== undefined) {
                        this.open(error);
                        throw error;
                    }
                    const now = Date.now();
                    if (!this.failures || now - this.windowStart >= this.options.windowMs) {
                        this.failures = 0;
                        this.windowStart = now;
                    }
                    if (++this.failures >= this.options.failureThreshold) this.open(error);
                }
            } else if (this.status !== 'closed' && this.serverDelay(error) !== undefined) {
                // Concurrent responses may extend an outage, but cannot reopen a recovered circuit.
                this.open(error);
            }
            throw error;
        } finally {
            if (probe && context === this.contextGeneration) this.probing = false;
        }
    }
}

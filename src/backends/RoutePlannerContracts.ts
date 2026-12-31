import { isIP } from 'node:net';
import type { IIpBlock, IFailingAddress, IRoutePlannerDetails, RoutePlannerType, IpBlockType } from '../typings/Interfaces';
import { ProtocolResponseError } from './ProtocolValidation';

export type LavalinkRoutePlannerSnapshot =
    | { backend: 'lavalink'; enabled: false }
    | { backend: 'lavalink'; enabled: true; class: RoutePlannerType; details: IRoutePlannerDetails };

export interface NodeLinkRoutePlannerSnapshot {
    backend: 'nodelink';
    class: 'BalancingIpRoutePlanner';
    details: {
        ipBlock: { type: IpBlockType; size: number };
        failingAddresses: IFailingAddress[];
        strategy: string;
        currentAddress: null;
        blockIndex: null;
        ipIndex: null;
    };
}

export type RoutePlannerSnapshot = LavalinkRoutePlannerSnapshot | NodeLinkRoutePlannerSnapshot;

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, max = 256): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}
function decimal(value: unknown): value is string {
    return typeof value === 'string' && /^\d{1,128}$/.test(value);
}
function invalid(field: string): never {
    throw new ProtocolResponseError('route planner', field);
}
function readFailingAddresses(value: unknown): IFailingAddress[] {
    if (!Array.isArray(value)) return invalid('failing addresses');
    return value.map(item => {
        if (!record(item) || !text(item.failingAddress) || typeof item.failingTimestamp !== 'number' ||
            !Number.isSafeInteger(item.failingTimestamp) || !text(item.failingTime, 512)) return invalid('failing address');
        return { failingAddress: item.failingAddress, failingTimestamp: item.failingTimestamp, failingTime: item.failingTime };
    });
}

/** Keep the NodeLink count of blocks separate from Lavalink's decimal address count. */
export function readRoutePlannerSnapshot(backend: 'lavalink' | 'nodelink', status: number, value: unknown): RoutePlannerSnapshot {
    if (status === 204 && backend === 'lavalink' && value === null) return { backend, enabled: false };
    if (status !== 200 || !record(value) || !record(value.details) || !record(value.details.ipBlock)) return invalid('status envelope');
    const d = value.details, block = value.details.ipBlock;
    if (block.type !== 'Inet4Address' && block.type !== 'Inet6Address') return invalid('IP block family');
    const failingAddresses = readFailingAddresses(d.failingAddresses);
    if (backend === 'nodelink') {
        if (value.class !== 'BalancingIpRoutePlanner' || typeof block.size !== 'number' ||
            !Number.isSafeInteger(block.size) || block.size < 0 || !text(d.strategy) ||
            d.currentAddress !== null || d.blockIndex !== null || d.ipIndex !== null) return invalid('NodeLink planner details');
        return { backend, class: value.class, details: {
            ipBlock: { type: block.type, size: block.size }, failingAddresses, strategy: d.strategy,
            currentAddress: null, blockIndex: null, ipIndex: null
        } };
    }
    if (!decimal(block.size)) return invalid('Lavalink address count');
    const ipBlock: IIpBlock = { type: block.type, size: block.size };
    const details: IRoutePlannerDetails = { ipBlock, failingAddresses };
    const kind = value.class;
    if (kind === 'RotatingIpRoutePlanner') {
        if (!text(d.rotateIndex) || !text(d.ipIndex) || !text(d.currentAddress)) return invalid('rotating IP planner');
        Object.assign(details, { rotateIndex: d.rotateIndex, ipIndex: d.ipIndex, currentAddress: d.currentAddress });
    } else if (kind === 'NanoIpRoutePlanner' || kind === 'RotatingNanoIpRoutePlanner') {
        if (!text(d.currentAddressIndex)) return invalid('nano planner index');
        details.currentAddressIndex = d.currentAddressIndex;
        if (kind === 'RotatingNanoIpRoutePlanner') {
            if (!text(d.blockIndex)) return invalid('nano planner block index');
            details.blockIndex = d.blockIndex;
        }
    } else if (kind !== 'BalancingIpRoutePlanner') return invalid('planner class');
    return { backend, enabled: true, class: kind, details };
}

/** A Java InetAddress can include a leading slash; do not send a hostname for resolution. */
export function routePlannerAddress(value: string): string {
    if (typeof value !== 'string') throw new TypeError('Invalid route planner IP address');
    const address = value.startsWith('/') ? value.slice(1) : value;
    if (address.length > 128 || isIP(address) === 0) throw new TypeError('Invalid route planner IP address');
    return address;
}

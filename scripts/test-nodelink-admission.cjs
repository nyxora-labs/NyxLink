const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {Manager,HttpError}=require('../dist');
const {event}=require('../tests/helpers/v4-server.cjs');
const {withBackendLab}=require('../tests/helpers/backend-lab.cjs');

// This deliberately low guild quota exists only in a disposable loopback
// container with providers disabled. Never run this probe on external nodes.
const first='923456789012345678';
const other='923456789012345679';
const report={scope:'official NodeLink guild admission, isolated local HTTP only',passed:false,attempts:0,stage:'startup'};
(async()=>{
  try{
    await withBackendLab(async lab=>{
      const backend=lab.backends[0];
      assert.equal(backend.kind,'nodelink');assert.equal(backend.version,'3.10.0');
      report.version=backend.version;
      const manager=new Manager({nodes:[backend],send(){throw new Error('Discord gateway forbidden');},
        options:{database:{type:'memory'},resume:false,node:{circuitBreaker:{failureThreshold:1,cooldownMs:100}}}});
      manager.on('nodeError',()=>{});
      try{
        const ready=event(manager,'nodeReady',15000);
        await manager.init('823456789012345678');const [node]=await ready;
        assert.equal(node.circuit.enabled,true);
        report.stage='create-first-guild';
        await node.rest.updatePlayer(first,{volume:25,paused:true});
        report.stage='bounded-admission';
        let rejected;
        // Each filter command costs three admission tokens; stop on the first
        // 429. The bounded loop tolerates small timing variations, not retry storms.
        for(let i=0;i<5;i++){
          report.attempts++;
          try{
            await node.rest.updatePlayer(first,{filters:{timescale:{speed:1+i/100}}});
          }catch(error){
            if(!(error instanceof HttpError)||error.statusCode!==429)throw error;
            rejected=error;break;
          }
        }
        assert.ok(rejected,'Expected isolated guild to reach its configured admission quota');
        assert.ok(rejected.retryAfterMs>0);
        assert.equal(rejected.body.message,`Guild ${first} rate limit exceeded.`);
        assert.equal(node.circuit.state,'closed','A confirmed guild 429 must not open the node circuit');
        report.stage='unaffected-guild';
        const healthy=await node.rest.updatePlayer(other,{volume:35,paused:true});
        assert.equal(healthy.guildId,other);assert.equal(healthy.volume,35);
        report.retryAfterMs=rejected.retryAfterMs;
        report.otherGuildAccepted=true;report.circuitState=node.circuit.state;
      }finally{await manager.shutdown();}
    },{admissionProbe:true});
    report.stage='complete';report.passed=true;
  }catch(error){
    // Report the fixed classification only; raw upstream error bodies can
    // contain session identifiers, paths or stack traces.
    report.errorCode=typeof error?.code==='string'?error.code:error?.name||'Error';
    process.exitCode=1;
  }finally{
    await fs.mkdir('.runtime/extensions',{recursive:true});
    await fs.writeFile('.runtime/extensions/admission-report.json',JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
  }
})().catch(error=>{console.error(error?.name||'Error');process.exitCode=1;});

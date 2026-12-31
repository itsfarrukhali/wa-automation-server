// Uses explicit operations env only; no .env fallback and no production DB names.
import { MongoClient,BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir,writeFile } from 'node:fs/promises';
import { validateOperationsUri } from '../src/utils/maintenance/backupVault.js';
const execute=promisify(execFile);
const clients=[];
async function snapshot(uri,database){
 const client=await new MongoClient(uri,{serverSelectionTimeoutMS:10_000}).connect();clients.push(client);
 const db=client.db(database),result={};
 for(const item of (await db.listCollections({},{nameOnly:true}).toArray()).sort((a,b)=>a.name.localeCompare(b.name))){
  const hash=createHash('sha256');let count=0;
  for await(const document of db.collection(item.name).find().sort({_id:1})){hash.update(BSON.serialize(document));count++;}
  const indexes=(await db.collection(item.name).listIndexes().toArray()).map(({ns,...index})=>index).sort((a,b)=>a.name.localeCompare(b.name));
  result[item.name]={count,sha256:hash.digest('hex'),indexes};
 }
 return result;
}
try{
 validateOperationsUri(process.env.BACKUP_SOURCE_URI,'zario_staging');
 validateOperationsUri(process.env.BACKUP_RECOVERY_URI,'zario_staging_recovery');
 if(process.env.RECOVERY_TARGET_APPROVED!=='true'||process.env.BACKUP_STORAGE_APPROVED!=='true'||process.env.BACKUP_QUIESCENT_CONFIRMED!=='true')throw new Error('Approved storage, separate target and a quiescent staging window are required');
 const initialTarget=await snapshot(process.env.BACKUP_RECOVERY_URI,'zario_staging_recovery');
 if(Object.keys(initialTarget).length)throw new Error('Recovery target must be empty');
 const expected=await snapshot(process.env.BACKUP_SOURCE_URI,'zario_staging');
 const dumped=await execute(process.execPath,['scripts/hosted-backup.js','backup'],{timeout:20*60_000,maxBuffer:1024*1024});
 const uploaded=JSON.parse(dumped.stdout.trim().split('\n').at(-1));
 await execute(process.execPath,['scripts/hosted-backup.js','recover',uploaded.key],{timeout:20*60_000,maxBuffer:1024*1024});
 const recovered=await snapshot(process.env.BACKUP_RECOVERY_URI,'zario_staging_recovery');
 const sourceAfter=await snapshot(process.env.BACKUP_SOURCE_URI,'zario_staging');
 if(JSON.stringify(expected)!==JSON.stringify(sourceAfter)||JSON.stringify(expected)!==JSON.stringify(recovered))throw new Error('Snapshot, source stability or index comparison failed');
 const report={success:true,testedAt:new Date().toISOString(),objectKey:uploaded.key,sourceDatabase:'zario_staging',recoveryDatabase:'zario_staging_recovery',collections:Object.fromEntries(Object.entries(expected).map(([name,item])=>[name,{count:item.count,indexCount:item.indexes.length}]))};
 await mkdir('node_modules/.cache',{recursive:true});await writeFile('node_modules/.cache/hosted-recovery-result.json',JSON.stringify(report,null,2),{mode:0o600});
 console.log('PASS: hosted encrypted backup downloaded, authenticated, restored and compared with a stable staging snapshot; source/target namespaces were distinct.');
}catch{console.error('Hosted recovery acceptance did not pass. Check approved credentials, empty target and quiescent staging; raw errors/data suppressed.');process.exitCode=1;}
finally{await Promise.allSettled(clients.map(client=>client.close()));}

import { spawn } from 'node:child_process';
import { mkdtemp,writeFile,chmod,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,dirname,resolve,basename } from 'node:path';

export async function runMongoTool(command,args,uri){
 if(!['mongodump','mongorestore'].includes(command))throw new Error('Unsupported maintenance tool');
 const directory=await mkdtemp(join(tmpdir(),'zario-mongo-config-'));
 try{
  await chmod(directory,0o700);
  const config=join(directory,'connection.yml');
  await writeFile(config,`uri: ${JSON.stringify(uri)}\n`,{mode:0o600});
  await new Promise((resolve,reject)=>{
   const child=spawn(command,['--config',config,...args],{stdio:['ignore','ignore','ignore'],shell:false});
   child.once('error',()=>reject(new Error(`${command} could not start. Check installed MongoDB Database Tools.`)));
   child.once('close',code=>code===0?resolve():reject(new Error(`${command} failed. Raw tool output suppressed to protect database credentials.`)));
  });
 }finally{
  if(dirname(resolve(directory))===resolve(tmpdir())&&basename(directory).startsWith('zario-mongo-config-'))await rm(directory,{recursive:true,force:true});
 }
}

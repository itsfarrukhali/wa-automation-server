// Deliberately does not load .env: only the operator's explicit operations file is used.
import { S3Client,GetObjectCommand } from '@aws-sdk/client-s3';
import { MongoClient } from 'mongodb';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { mkdtemp,writeFile,rm,chmod } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { encryptArchive,decryptArchive,encryptionKey,sha256,validateStorageConfig,validBackupKey,uploadVerified,pruneOwnedBackups } from '../src/utils/maintenance/backupVault.js';
const execute=promisify(execFile);
const sourceDb='zario_staging',targetDb='zario_staging_recovery';
const config={approved:process.env.BACKUP_STORAGE_APPROVED,privateConfirmed:process.env.BACKUP_BUCKET_PRIVATE_CONFIRMED,endpoint:process.env.BACKUP_S3_ENDPOINT,bucket:process.env.BACKUP_BUCKET,prefix:'zario/staging/',retentionDays:Number(process.env.BACKUP_RETENTION_DAYS||14)};
let directory,target;
function requireUri(uri,database){
 if(!/^mongodb(?:\+srv)?:\/\//.test(uri||''))throw new Error('Explicit MongoDB operations URI is required');
 if(/(?:tlsInsecure|tlsAllowInvalidCertificates|tlsAllowInvalidHostnames)=true|sslValidate=false/i.test(uri))throw new Error('TLS verification may not be disabled');
 const selected=decodeURIComponent(uri.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/)?.[1]||'');
 if(selected&&selected!==database)throw new Error('Explicit database selection does not match the approved operations database');
 return uri;
}
async function tool(name,uri,args){
 const secretFile=join(directory,`${name}.yml`);await writeFile(secretFile,`uri: ${JSON.stringify(uri)}\n`,{mode:0o600});
 try{await execute(name,['--config',secretFile,'--quiet',...args],{timeout:15*60_000,maxBuffer:1024*1024});}
 catch{throw new Error(`${name} failed; raw tool output suppressed to protect credentials`);}
 finally{await rm(secretFile,{force:true});}
}
try{
 validateStorageConfig(config);
 if(!process.env.BACKUP_ACCESS_KEY_ID||!process.env.BACKUP_SECRET_ACCESS_KEY)throw new Error('Restricted backup storage credentials are required');
 const key=encryptionKey(process.env.BACKUP_ENCRYPTION_KEY_BASE64);
 const client=new S3Client({endpoint:config.endpoint,region:process.env.BACKUP_REGION||'auto',forcePathStyle:true,credentials:{accessKeyId:process.env.BACKUP_ACCESS_KEY_ID,secretAccessKey:process.env.BACKUP_SECRET_ACCESS_KEY}});
 directory=await mkdtemp(join(tmpdir(),'zario-vault-'));await chmod(directory,0o700);
 const archive=join(directory,'archive.gz'),encrypted=join(directory,'archive.zab');
 const mode=process.argv[2];
 if(mode==='backup'){
  const uri=requireUri(process.env.BACKUP_SOURCE_URI,sourceDb);
  await tool('mongodump',uri,['--db',sourceDb,`--archive=${archive}`,'--gzip']);
  await encryptArchive(archive,encrypted,key);await rm(archive);
  const objectKey=`${config.prefix}backup-${Date.now()}-${randomBytes(8).toString('hex')}.zab`;
  const result=await uploadVerified({client,bucket:config.bucket,key:objectKey,file:encrypted,downloadPath:join(directory,'verify.zab')});
  const deleted=await pruneOwnedBackups({client,bucket:config.bucket,prefix:config.prefix,retentionDays:config.retentionDays,keepKey:objectKey});
  console.log(JSON.stringify({success:true,...result,retentionDays:config.retentionDays,expiredOwnedBackupsDeleted:deleted}));
 }else if(mode==='recover'){
  if(process.env.RECOVERY_TARGET_APPROVED!=='true')throw new Error('Separate hosted recovery target must be explicitly approved');
  const objectKey=process.argv[3];if(!validBackupKey(objectKey))throw new Error('Explicit trusted backup object key is required');
  const uri=requireUri(process.env.BACKUP_RECOVERY_URI,targetDb);
  target=await new MongoClient(uri,{serverSelectionTimeoutMS:10_000}).connect();
  if((await target.db(targetDb).listCollections({}, {nameOnly:true}).toArray()).length)throw new Error('Recovery target must be empty; no drop/overwrite is permitted');
  const object=await client.send(new GetObjectCommand({Bucket:config.bucket,Key:objectKey}));
  await pipeline(object.Body,createWriteStream(encrypted,{flags:'wx',mode:0o600}));
  if(!/^[a-f0-9]{64}$/.test(object.Metadata?.sha256||'')||await sha256(encrypted)!==object.Metadata.sha256)throw new Error('Stored backup checksum mismatch');
  await decryptArchive(encrypted,archive,key);
  await tool('mongorestore',uri,[`--archive=${archive}`,'--gzip','--nsInclude',`${sourceDb}.*`,'--nsFrom',`${sourceDb}.*`,'--nsTo',`${targetDb}.*`]);
  const counts={};for(const entry of await target.db(targetDb).listCollections({}, {nameOnly:true}).toArray())counts[entry.name]=await target.db(targetDb).collection(entry.name).countDocuments();
  console.log(JSON.stringify({success:true,recoveryDatabase:targetDb,restoredCollectionCounts:counts,note:'Operator must compare snapshot counts, representative records and indexes before accepting hosted recovery.'}));
 }else throw new Error('Usage: hosted-backup.js backup | recover <trusted-object-key>');
}catch(error){
 const message=String(error.message||'');
 // Only static messages authored in this CLI are eligible for output.
 const safe=/^(Approved|Backup |Explicit |Restricted |BACKUP_|Separate |Recovery target|Stored backup|Invalid |TLS |mongodump failed|mongorestore failed|Usage:)/.test(message)&&!message.includes('://');
 console.error(safe?message:'Backup/recovery failed; raw dependency output suppressed to protect secrets.');process.exitCode=1;
}finally{
 await Promise.allSettled([target?.close()]);
 if(directory&&dirname(resolve(directory))===resolve(tmpdir())&&basename(directory).startsWith('zario-vault-'))await rm(directory,{recursive:true,force:true});
}

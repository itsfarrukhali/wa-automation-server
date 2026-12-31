import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, open, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { PutObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';

const MAGIC=Buffer.from('ZARIOBK1');
export function validateOperationsUri(uri,database){
 if(!/^mongodb(?:\+srv)?:\/\//.test(uri||''))throw new Error('Explicit MongoDB operations URI is required');
 const options=new URLSearchParams(uri.split('?')[1]||'');
 for(const [name,value] of options){
  if((/^(tlsInsecure|tlsAllowInvalidCertificates|tlsAllowInvalidHostnames)$/i.test(name)&&value.toLowerCase()==='true')||(/^(ssl|tls|sslValidate)$/i.test(name)&&value.toLowerCase()==='false'))throw new Error('TLS verification may not be disabled');
 }
 if(!uri.startsWith('mongodb+srv://')&&!/^(true)$/i.test(options.get('tls')||options.get('ssl')||''))throw new Error('TLS is required for hosted maintenance');
 const selected=decodeURIComponent(uri.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/)?.[1]||'');
 if(selected&&selected!==database)throw new Error('Explicit database selection does not match the approved operations database');
 return uri;
}
export function encryptionKey(value){
 const key=Buffer.from(value||'','base64');
 if(key.length!==32)throw new Error('BACKUP_ENCRYPTION_KEY_BASE64 must decode to 32 bytes');
 return key;
}
export async function encryptArchive(source,destination,key){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 const output=createWriteStream(destination,{flags:'wx',mode:0o600});
 output.write(Buffer.concat([MAGIC,iv]));
 await pipeline(createReadStream(source),cipher,output);
 await appendFile(destination,cipher.getAuthTag());
}
export async function decryptArchive(source,destination,key){
 const size=(await stat(source)).size;
 if(size<MAGIC.length+12+16)throw new Error('Invalid encrypted backup');
 const file=await open(source,'r');
 let header,tag;
 try{header=Buffer.alloc(20);tag=Buffer.alloc(16);await file.read(header,0,20,0);await file.read(tag,0,16,size-16);}finally{await file.close();}
 if(!header.subarray(0,8).equals(MAGIC))throw new Error('Invalid backup format');
 const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(8));decipher.setAuthTag(tag);
 await pipeline(createReadStream(source,{start:20,end:size-17}),decipher,createWriteStream(destination,{flags:'wx',mode:0o600}));
 // Callers must not run mongorestore unless the entire authenticated decrypt resolves.
}
export async function sha256(file){
 const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');
}
export function validateStorageConfig(config){
 if(config.approved!=='true'||config.privateConfirmed!=='true')throw new Error('Approved private backup storage is required');
 const endpoint=new URL(config.endpoint);
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw new Error('Backup endpoint must be plain HTTPS without embedded credentials');
 if(!/^[a-z0-9][a-z0-9._-]{2,62}$/i.test(config.bucket||''))throw new Error('Explicit backup bucket is required');
 if(config.prefix!=='zario/staging/')throw new Error('Backup prefix must be zario/staging/');
 if(!Number.isInteger(config.retentionDays)||config.retentionDays<7||config.retentionDays>90)throw new Error('Backup retention must be 7 to 90 days');
}
export function validBackupKey(key){return /^zario\/staging\/backup-\d{13}-[a-f0-9]{16}\.zab$/.test(key);}
export async function uploadVerified({client,bucket,key,file,downloadPath}){
 if(!validBackupKey(key))throw new Error('Invalid backup object key');
 const digest=await sha256(file);
 await client.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:createReadStream(file),ContentLength:(await stat(file)).size,ContentType:'application/octet-stream',Metadata:{sha256:digest,format:'zario-aes256gcm-v1'}}));
 const object=await client.send(new GetObjectCommand({Bucket:bucket,Key:key}));
 await pipeline(object.Body,createWriteStream(downloadPath,{flags:'wx',mode:0o600}));
 if(await sha256(downloadPath)!==digest)throw new Error('Uploaded backup verification failed');
 return {key,sha256:digest};
}
export async function pruneOwnedBackups({client,bucket,prefix,retentionDays,keepKey,now=new Date()}){
 if(prefix!=='zario/staging/'||!validBackupKey(keepKey)||!Number.isInteger(retentionDays)||retentionDays<7||retentionDays>90)throw new Error('Unsafe retention scope');
 const cutoff=now.getTime()-retentionDays*86400_000;
 let token,deleted=0;
 do{
  const page=await client.send(new ListObjectsV2Command({Bucket:bucket,Prefix:prefix,ContinuationToken:token}));
  for(const object of page.Contents||[]){
   if(object.Key!==keepKey&&validBackupKey(object.Key)&&new Date(object.LastModified).getTime()<cutoff){
    await client.send(new DeleteObjectCommand({Bucket:bucket,Key:object.Key}));deleted++;
   }
  }
  token=page.IsTruncated?page.NextContinuationToken:undefined;
  if(page.IsTruncated&&!token)throw new Error('Incomplete retention listing');
 }while(token);
 return deleted;
}

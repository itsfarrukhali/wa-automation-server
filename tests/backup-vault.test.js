import assert from 'node:assert/strict';
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { encryptArchive,decryptArchive,validateStorageConfig,validateOperationsUri,validBackupKey,uploadVerified,pruneOwnedBackups } from '../src/utils/maintenance/backupVault.js';

describe('Encrypted off-host backup safeguards',()=>{
 let directory;
 before(async()=>{directory=await mkdtemp(join(tmpdir(),'zario-vault-test-'));});
 after(async()=>{if(directory&&dirname(resolve(directory))===resolve(tmpdir())&&basename(directory).startsWith('zario-vault-test-'))await rm(directory,{recursive:true,force:true});});
 it('round-trips an authenticated archive without placing plaintext in the encrypted object',async()=>{
  const key=randomBytes(32),source=join(directory,'plain'),encrypted=join(directory,'sealed'),restored=join(directory,'opened');
  await writeFile(source,'synthetic private archive content');await encryptArchive(source,encrypted,key);
  assert.equal((await readFile(encrypted)).includes(Buffer.from('synthetic private')),false);
  await decryptArchive(encrypted,restored,key);assert.equal(await readFile(restored,'utf8'),'synthetic private archive content');
 });
 it('rejects modified or wrong-key ciphertext before any restore command can run',async()=>{
  const bytes=await readFile(join(directory,'sealed'));bytes[25]^=1;
  const changed=join(directory,'changed');await writeFile(changed,bytes);
  await assert.rejects(decryptArchive(changed,join(directory,'bad-open'),randomBytes(32)));
 });
 it('requires approved private HTTPS storage and a narrow retention prefix',()=>{
  const valid={approved:'true',privateConfirmed:'true',endpoint:'https://storage.example.test',bucket:'qa-backups',prefix:'zario/staging/',retentionDays:14};
  validateStorageConfig(valid);
  for(const edit of [{approved:'false'},{endpoint:'http://storage.test'},{endpoint:'https://secret@storage.test'},{prefix:'../'},{retentionDays:1}])assert.throws(()=>validateStorageConfig({...valid,...edit}));
 });
 it('validates encrypted source/target scope before even a snapshot connection',()=>{
  validateOperationsUri('mongodb+srv://qa@cluster.example/zario_staging','zario_staging');
  for(const uri of ['mongodb+srv://qa@cluster.example/production','mongodb+srv://qa@cluster.example/zario_staging?tls=false','mongodb+srv://qa@cluster.example/zario_staging?tlsInsecure=%74rue','mongodb://cluster.example/zario_staging'])assert.throws(()=>validateOperationsUri(uri,'zario_staging'));
 });
 it('prunes only owned expired keys and always retains the verified current backup',async()=>{
  const keep='zario/staging/backup-1735689600000-aabbccddeeff0011.zab';
  const old='zario/staging/backup-1735689600001-aabbccddeeff0012.zab';
  const deleted=[];
  const client={send:async command=>{
   if(command.constructor.name==='ListObjectsV2Command')return {Contents:[keep,old,'zario/staging/customer-export.csv','other/backup-1735689600001-aabbccddeeff0012.zab'].map(Key=>({Key,LastModified:new Date('2025-01-01')}))};
   deleted.push(command.input.Key);return {};
  }};
  assert.equal(await pruneOwnedBackups({client,bucket:'qa',prefix:'zario/staging/',retentionDays:14,keepKey:keep,now:new Date('2026-01-01')}),1);
  assert.deepEqual(deleted,[old]);assert.equal(validBackupKey('zario/staging/../../secret'),false);
 });
 it('downloads and verifies uploaded bytes before allowing retention cleanup',async()=>{
  const file=join(directory,'sealed');let stored;
  const client={send:async command=>{
   if(command.constructor.name==='PutObjectCommand'){const chunks=[];for await(const chunk of command.input.Body)chunks.push(chunk);stored=Buffer.concat(chunks);return {};}
   return {Body:Readable.from([stored])};
  }};
  const key='zario/staging/backup-1735689600002-aabbccddeeff0013.zab';
  assert.equal((await uploadVerified({client,bucket:'qa',key,file,downloadPath:join(directory,'download')})).key,key);
 });
 it('rejects a corrupted remote download rather than reporting a usable backup',async()=>{
  const client={send:async command=>{if(command.constructor.name==='PutObjectCommand'){for await(const _chunk of command.input.Body){}return {};}return {Body:Readable.from([Buffer.from('corrupt')])};}};
  await assert.rejects(uploadVerified({client,bucket:'qa',key:'zario/staging/backup-1735689600003-aabbccddeeff0014.zab',file:join(directory,'sealed'),downloadPath:join(directory,'corrupt-download')}),/verification failed/);
 });
});

import fs from 'node:fs';
import path from 'node:path';
import { runMongoTool } from '../src/utils/maintenance/mongoToolRunner.js';
const uri=process.env.MONGODB_URI, database=process.env.MONGODB_DB_NAME;
if(!uri){console.error('MONGODB_URI is required.');process.exit(1);}
if(!/^[A-Za-z0-9_-]{1,63}$/.test(database||'')){console.error('MONGODB_DB_NAME must be an explicit database name without namespace wildcards.');process.exit(1);}
const root=path.resolve(process.cwd(),'backups');fs.mkdirSync(root,{recursive:true,mode:0o700});
const output=path.join(root,`mongo-${new Date().toISOString().replace(/[:.]/g,'-')}`);
try{await runMongoTool('mongodump',['--out',output,'--db',database],uri);console.log(`[backup] Completed: ${output}`);}
catch(error){console.error(`[backup] ${error.message}`);process.exitCode=1;}

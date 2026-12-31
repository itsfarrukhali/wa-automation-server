import fs from 'node:fs';
import path from 'node:path';
import { runMongoTool } from '../src/utils/maintenance/mongoToolRunner.js';
const uri=process.env.MONGODB_URI,database=process.env.MONGODB_DB_NAME,backup=process.argv[2];
if(!uri){console.error('MONGODB_URI is required.');process.exit(1);}
if(!backup){console.error('Usage: node scripts/restore-mongodb.js <backup-path> [--drop]');process.exit(1);}
if(!/^[A-Za-z0-9_-]{1,63}$/.test(database||'')){console.error('MONGODB_DB_NAME must be an explicit database name without namespace wildcards.');process.exit(1);}
const resolved=path.resolve(process.cwd(),backup);
if(!fs.existsSync(resolved)){console.error('Backup path does not exist.');process.exit(1);}
const args=['--nsInclude',`${database}.*`];if(process.argv.includes('--drop'))args.push('--drop');args.push(resolved);
try{await runMongoTool('mongorestore',args,uri);console.log('[restore] Completed.');}
catch(error){console.error(`[restore] ${error.message}`);process.exitCode=1;}

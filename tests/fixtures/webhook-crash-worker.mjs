import mongoose from 'mongoose';
import '../../src/models/customer.model.js';
import '../../src/models/automationRule.model.js';
import MessageLog from '../../src/models/messagelog.model.js';
import { processWhatsAppWebhook } from '../../src/services/webhook.service.js';
if(!/^mongodb:\/\/127\.0\.0\.1:/.test(process.env.MONGODB_URI||''))throw new Error('Crash fixture only accepts disposable local MongoDB');
await mongoose.connect(process.env.MONGODB_URI);
const create=MessageLog.create.bind(MessageLog);
MessageLog.create=async data=>{
 const result=await create(data);
 process.send?.({phase:'inbound-persisted'});
 await new Promise(()=>{});
 return result;
};
await processWhatsAppWebhook(JSON.parse(process.env.QA_WEBHOOK_PAYLOAD));
throw new Error('Crash fixture unexpectedly completed');

import mongoose from 'mongoose';
import { setWhatsAppFetchImplementation } from '../../src/utils/whatsapp/sendMessage.utils.js';
import { runDueScheduledMessagesForBusiness } from '../../src/services/scheduler.service.js';
import Booking from '../../src/models/booking.model.js';
import '../../src/models/customer.model.js';
import Business from '../../src/models/business/business.model.js';
if(!/^mongodb:\/\/127\.0\.0\.1:/.test(process.env.MONGODB_URI||''))throw new Error('Crash fixture only accepts local disposable MongoDB');
await mongoose.connect(process.env.MONGODB_URI);
const mode=process.env.QA_CRASH_MODE;
setWhatsAppFetchImplementation(async()=>{
 await mongoose.connection.db.collection('qa_provider_acceptance').insertOne({kind:'simulated_acceptance'});
 if(mode==='before-response'){
  process.send?.({phase:'provider-accepted'});
  await new Promise(()=>{});
 }
 return {ok:true,status:200,json:async()=>({messages:[{id:'wamid.crash-fixture'}]})};
});
if(mode==='after-persist')Booking.schema.methods.trackReminderSent=Booking.prototype.trackReminderSent=async()=>{
 process.send?.({phase:'acceptance-persisted'});
 await new Promise(()=>{});
};
const business=await Business.findById(process.env.QA_BUSINESS_ID).select('+whatsapp.accessToken +whatsapp.wabaId');
await runDueScheduledMessagesForBusiness(business,{type:'reminder'});
throw new Error('Crash fixture unexpectedly completed');

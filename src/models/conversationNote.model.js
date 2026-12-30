import mongoose from "mongoose";

const schema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
  authorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  text: { type: String, trim: true, required: true, maxlength: 4096 },
}, { timestamps: true });
schema.index({ businessId: 1, customerId: 1, _id: -1 });
export default mongoose.model("ConversationNote", schema);

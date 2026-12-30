import mongoose from "mongoose";

const conversationSchema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
  status: { type: String, enum: ["open", "pending", "resolved"], default: "open", required: true },
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

conversationSchema.index({ businessId: 1, customerId: 1 }, { unique: true });
export default mongoose.model("Conversation", conversationSchema);

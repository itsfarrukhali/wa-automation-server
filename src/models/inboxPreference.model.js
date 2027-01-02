import mongoose from "mongoose";

const schema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  pinnedCustomerIds: { type: [mongoose.Schema.Types.ObjectId], default: [], validate: { validator: (ids) => ids.length <= 3, message: "Maximum 3 pinned chats." } },
}, { timestamps: true });
schema.index({ businessId: 1, userId: 1 }, { unique: true });
export default mongoose.model("InboxPreference", schema);

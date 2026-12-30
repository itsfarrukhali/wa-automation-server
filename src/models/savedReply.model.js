import mongoose from "mongoose";

const savedReplySchema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  shortcut: { type: String, required: true, trim: true, lowercase: true, maxlength: 30, match: /^[a-z0-9_-]+$/ },
  text: { type: String, required: true, trim: true, maxlength: 4096 },
}, { timestamps: true });

savedReplySchema.index({ businessId: 1, shortcut: 1 }, { unique: true });
export default mongoose.model("SavedReply", savedReplySchema);

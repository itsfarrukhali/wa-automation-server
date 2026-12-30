import mongoose from "mongoose";

const schema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  note: { type: String, trim: true, maxlength: 4096, default: "" },
  status: { type: String, enum: ["", "open", "pending", "resolved"], default: "" },
  assignment: { type: String, enum: ["unchanged", "unassigned", "member"], default: "unchanged" },
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });
schema.index({ businessId: 1, name: 1 }, { unique: true });
export default mongoose.model("Macro", schema);

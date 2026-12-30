import mongoose from "mongoose";

const label = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  name: { type: String, trim: true, required: true, maxlength: 50 },
  color: { type: String, enum: ["green", "blue", "amber", "purple", "slate"], default: "blue" },
}, { timestamps: true });
label.index({ businessId: 1, name: 1 }, { unique: true });
const segment = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true },
  name: { type: String, trim: true, required: true, maxlength: 80 },
  filters: {
    labelId: { type: mongoose.Schema.Types.ObjectId, ref: "CustomerLabel", default: null },
    status: { type: String, enum: ["", "active", "inactive", "blocked"], default: "" },
    consent: { type: String, enum: ["", "opted_in", "opted_out"], default: "" },
    minVisits: { type: Number, min: 0, default: null },
    minSpent: { type: Number, min: 0, default: null },
    inactiveDays: { type: Number, min: 1, max: 3650, default: null },
  },
}, { timestamps: true });
segment.index({ businessId: 1, name: 1 }, { unique: true });
export const CustomerLabel = mongoose.model("CustomerLabel", label);
export const CustomerSegment = mongoose.model("CustomerSegment", segment);

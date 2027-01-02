import multer from "multer";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import { MAX_UPLOAD_BYTES } from "../utils/whatsapp/mediaPolicy.utils.js";

const parse = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 3, parts: 4, fieldSize: 4096, fieldNameSize: 100 } }).single("file");
const inFlight = new Map();
let total = 0;
// Hold the bounded memory slot through upload/send or private download completion.
export function mediaRequestSlot(req, res, next) {
  const user = req.user.userId;
  if (total >= 4 || (inFlight.get(user) || 0) >= 2) return next(new AppError("Another media operation is in progress. Please try again shortly.", 429));
  total++; inFlight.set(user, (inFlight.get(user) || 0) + 1);
  let released = false;
  const release = () => { if (released) return; released = true; total--; const left = (inFlight.get(user) || 1) - 1; if (left) inFlight.set(user, left); else inFlight.delete(user); };
  req.releaseMediaSlot = release;
  res.once("finish", release);
  // A disconnected browser does not cancel a provider send already in flight.
  // Keep that memory slot occupied until the controller has really finished.
  res.once("close", () => { if (!res.locals.mediaWorking) release(); });
  next();
}
export function parseMessageUpload(req, res, next) {
  if (!req.is("multipart/form-data")) return next(new AppError("Send the attachment as multipart/form-data.", 415));
  parse(req, res, error => {
    if (error) return next(new AppError(error.code === "LIMIT_FILE_SIZE" ? "Attachments cannot exceed 8 MB." : "Upload one file with customerId, optional caption and reply target.", error.code === "LIMIT_FILE_SIZE" ? 413 : 422));
    if (!req.file) return next(new AppError("Choose a file to attach.", 422));
    next();
  });
}

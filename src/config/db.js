import mongoose from "mongoose";
import { env } from "../lib/env.js";

const connectToDB = async () => {
  try {
    const conn = await mongoose.connect(
      env.MONGODB_URI,
      env.MONGODB_DB_NAME ? { dbName: env.MONGODB_DB_NAME } : {},
    );
    console.log(`✅ MongoDB Connected: ${conn.connection.host}`);
    // Handle connection events
    mongoose.connection.on("error", (err) => {
      console.error(`❌ MongoDB connection error: ${err}`);
    });
    mongoose.connection.on("disconnected", () => {
      console.warn("⚠️ MongoDB disconnected");
    });
    return conn;
  } catch (error) {
    console.error(`❌ Error: ${error.message}`);
    throw error;
  }
};

export default connectToDB;

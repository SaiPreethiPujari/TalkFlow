import dns from 'node:dns';
import mongoose from 'mongoose';

// Fix Windows Node.js DNS lookup issues with MongoDB Atlas on Windows
try {
  dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {
  // fallback to system default
}

export async function connectDB(uri) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 15000,
    socketTimeoutMS: 45000,
    heartbeatFrequencyMS: 10000,
    family: 4,
  });
  console.log('MongoDB connected');
}




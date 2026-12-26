import mongoose from 'mongoose';
import { beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { env } from '../config/env';

beforeAll(async () => {
  // Set testing environment variables
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test_secret';

  // Les tests vident les collections après chaque test : on force toujours la base
  // gmboutique_test (dbName prime sur le nom de base présent dans l'URI), quelle que
  // soit l'URI configurée, pour ne jamais effacer la base de prod ni la base de dev.
  await mongoose.connect(env.MONGODB_URI, { dbName: 'gmboutique_test' });
});

afterAll(async () => {
  // Disconnect and stop the server after all tests
  await mongoose.disconnect();
});

afterEach(async () => {
  // Clear all data after each test to ensure isolation
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    const collection = collections[key];
    await collection.deleteMany({});
  }
});

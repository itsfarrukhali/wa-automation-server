import bcrypt from "bcryptjs";

const generateSalt = bcrypt.genSalt;

export const mochaHooks = {
  beforeAll() {
    if (process.env.NODE_ENV !== "test") throw new Error("QA hooks require NODE_ENV=test.");
    // Exercise real hashing and comparison without spending production work
    // factor time on the fresh synthetic users that each test creates.
    bcrypt.genSalt = () => generateSalt(4);
  },
  afterAll() {
    bcrypt.genSalt = generateSalt;
  },
};

// seed/categories.js
import Category from "../src/models/common/categorySchema.js";

const defaultCategories = [
  { name: "salon", displayName: "Salon / Beauty Parlor" },
  { name: "clinic", displayName: "Clinic / Medical" },
  { name: "restaurant", displayName: "Restaurant / Café" },
  { name: "gym", displayName: "Gym / Fitness" },
  { name: "spa", displayName: "Spa / Wellness" },
  { name: "other", displayName: "Other" },
];

export const seedCategories = async () => {
  await Category.init();
  for (const name of Category.schema.path("name").enumValues) {
    const cat = defaultCategories.find((entry) => entry.name === name) ?? {
      name,
      displayName: name.split("_").map((word) => word[0].toUpperCase() + word.slice(1)).join(" "),
    };
    const now = new Date();
    await Category.findOneAndUpdate(
      { name: cat.name },
      { $setOnInsert: { isActive: true, ...cat, createdAt: now, updatedAt: now } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, timestamps: false },
    );
  }
  console.log("✅ Categories seeded");
};

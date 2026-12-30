import { seedCategories } from "../../seed/categories.js";
import { seedCities } from "../../seed/cities.js";

// Missing reference rows must exist before signup/onboarding can accept traffic.
// Insert-only seeders preserve disabled entries and administrator customizations.
export const ensureReferenceData = async () => {
  await seedCategories();
  await seedCities();
};

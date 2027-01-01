// Local setup only. Each ID pins the wording and choices shown when approved.
// Keep older IDs readable when introducing a revised template.
function question(id, label, ...choices) {
  return Object.freeze({
    id: id + "-v1",
    label,
    options: Object.freeze([...choices, "Not sure"]),
  });
}

// Ask only about the scope of a visit. No names, addresses, photos or free text.
const suggestions = new Map([
  [
    "diagnostic-v1",
    [
      question(
        "system",
        "Which system needs attention?",
        "Heating",
        "Cooling",
        "Both",
      ),
      question(
        "symptom",
        "What have you noticed?",
        "It won't start",
        "Little airflow",
        "Unusual noise",
        "Something else",
      ),
    ],
  ],
  [
    "hvac-tuneup-v1",
    [
      question(
        "tuneup-system",
        "Which system needs a tune-up?",
        "Heating",
        "Cooling",
        "Heat pump",
      ),
      question(
        "last-tuneup",
        "When was it last serviced?",
        "Within a year",
        "Over a year ago",
        "Never",
      ),
    ],
  ],
  [
    "pest-inspection-v1",
    [
      question(
        "pest-kind",
        "Which pests have you noticed?",
        "Ants",
        "Rodents",
        "Roaches",
        "Other pests",
      ),
      question(
        "pest-area",
        "Where have you seen signs of pests?",
        "Indoors",
        "Outdoors",
        "Both",
      ),
    ],
  ],
  [
    "termite-inspection-v1",
    [
      question(
        "termite-reason",
        "What prompted the inspection?",
        "Visible signs",
        "Routine check",
        "Property sale",
        "Other",
      ),
      question(
        "termite-area",
        "Which area should we check first?",
        "Inside the home",
        "Outside the home",
        "Garage",
        "Other",
      ),
    ],
  ],
  [
    "tree-assessment-v1",
    [
      question(
        "tree-count",
        "How many trees should we assess?",
        "1 tree",
        "2–3 trees",
        "4 or more trees",
      ),
      question(
        "tree-location",
        "Where are the trees?",
        "Front yard",
        "Backyard",
        "Side yard",
        "Several areas",
      ),
    ],
  ],
  [
    "stump-assessment-v1",
    [
      question(
        "stump-count",
        "How many stumps are there?",
        "1 stump",
        "2–3 stumps",
        "4 or more stumps",
      ),
      question(
        "stump-access",
        "How do you reach the stumps?",
        "Open yard",
        "Through a gate",
        "Other access",
      ),
    ],
  ],
  [
    "plumbing-visit-v1",
    [
      question(
        "plumbing-fixture",
        "Which fixture needs attention?",
        "Sink",
        "Toilet",
        "Tub or shower",
        "Other",
      ),
      question(
        "plumbing-issue",
        "What is the main issue?",
        "Slow drain",
        "Leak",
        "Low pressure",
        "Other",
      ),
    ],
  ],
  [
    "leak-check-v1",
    [
      question(
        "leak-room",
        "Where did you notice the leak?",
        "Kitchen",
        "Bathroom",
        "Basement",
        "Other",
      ),
      question(
        "leak-frequency",
        "When do you notice it?",
        "All the time",
        "During use",
        "Occasionally",
      ),
    ],
  ],
  [
    "electrical-check-v1",
    [
      question(
        "electrical-item",
        "What needs attention?",
        "Light",
        "Outlet",
        "Switch",
        "Other",
      ),
      question(
        "electrical-scope",
        "How much of the home is affected?",
        "One spot",
        "One room",
        "Several rooms",
      ),
    ],
  ],
  [
    "panel-review-v1",
    [
      question(
        "panel-purpose",
        "What are you planning?",
        "New appliance",
        "EV charger",
        "Remodel",
        "Other",
      ),
      question(
        "panel-location",
        "Where is the panel?",
        "Basement",
        "Garage",
        "Outside",
        "Other",
      ),
    ],
  ],
  [
    "lawn-visit-v1",
    [
      question(
        "lawn-goal",
        "What would you like help with?",
        "Regular care",
        "Bare spots",
        "Weeds",
        "Other",
      ),
      question(
        "lawn-area",
        "Which lawn areas need care?",
        "Front",
        "Back",
        "Entire yard",
      ),
    ],
  ],
  [
    "garden-visit-v1",
    [
      question(
        "garden-project",
        "What are you planning?",
        "New beds",
        "Refresh existing beds",
        "Both",
      ),
      question(
        "garden-light",
        "How much sun does the area get?",
        "Mostly sunny",
        "Partly sunny",
        "Mostly shady",
      ),
    ],
  ],
  [
    "roof-review-v1",
    [
      question(
        "roof-concern",
        "What prompted the visit?",
        "Leak",
        "Storm damage",
        "Age of roof",
        "Other",
      ),
      question(
        "roof-height",
        "How many stories is the home?",
        "1 story",
        "2 stories",
        "3 or more stories",
      ),
    ],
  ],
  [
    "gutter-review-v1",
    [
      question(
        "gutter-issue",
        "What have you noticed?",
        "Overflow",
        "Sagging",
        "Leaks",
        "Other",
      ),
      question(
        "gutter-area",
        "Which side needs attention?",
        "Front",
        "Back",
        "Side",
        "Several sides",
      ),
    ],
  ],
  [
    "cleaning-visit-v1",
    [
      question(
        "cleaning-baths",
        "How many bathrooms need cleaning?",
        "None",
        "1 bathroom",
        "2 bathrooms",
        "3 or more bathrooms",
      ),
      question(
        "cleaning-frequency",
        "How often would you like cleaning?",
        "One time",
        "Weekly",
        "Every two weeks",
        "Monthly",
      ),
    ],
  ],
  [
    "cleaning-walkthrough-v1",
    [
      question(
        "moveout-home",
        "What kind of home is it?",
        "House",
        "Apartment",
        "Townhome",
        "Other",
      ),
      question(
        "moveout-furniture",
        "Will the home be empty for cleaning?",
        "Yes",
        "Partly",
        "No",
      ),
    ],
  ],
  [
    "appliance-check-v1",
    [
      question(
        "appliance-kind",
        "Which appliance needs attention?",
        "Refrigerator",
        "Dishwasher",
        "Oven",
        "Other",
      ),
      question(
        "appliance-install",
        "How is it installed?",
        "Built in",
        "Freestanding",
      ),
    ],
  ],
  [
    "laundry-check-v1",
    [
      question(
        "laundry-machine",
        "Which machine needs attention?",
        "Washer",
        "Dryer",
        "Combination unit",
      ),
      question(
        "laundry-layout",
        "How are the machines arranged?",
        "Stacked",
        "Side by side",
        "Single machine",
      ),
    ],
  ],
  [
    "door-check-v1",
    [
      question(
        "door-size",
        "How wide is the garage door?",
        "Single car",
        "Double car",
        "Other",
      ),
      question(
        "door-issue",
        "What have you noticed?",
        "Won't open",
        "Won't close",
        "Unusual noise",
        "Other",
      ),
    ],
  ],
  [
    "opener-check-v1",
    [
      question(
        "opener-control",
        "Which control is affected?",
        "Remote",
        "Wall switch",
        "Keypad",
        "Several controls",
      ),
      question(
        "opener-frequency",
        "How often does it happen?",
        "Every time",
        "Sometimes",
        "Once",
      ),
    ],
  ],
  [
    "driveway-visit-v1",
    [
      question(
        "driveway-size",
        "How many cars fit side by side?",
        "1 car",
        "2 cars",
        "3 or more cars",
      ),
      question(
        "driveway-surface",
        "What is the driveway made of?",
        "Concrete",
        "Asphalt",
        "Pavers",
        "Other",
      ),
    ],
  ],
  [
    "exterior-assessment-v1",
    [
      question(
        "exterior-area",
        "What would you like washed?",
        "Siding",
        "Patio",
        "Deck",
        "Several surfaces",
        "Other",
      ),
      question(
        "exterior-condition",
        "What would you like removed?",
        "Dirt",
        "Green buildup",
        "Stains",
        "Other",
      ),
    ],
  ],
]);

for (const items of suggestions.values()) Object.freeze(items);

export function getQuestions(templateId) {
  return suggestions.get(templateId) ?? [];
}

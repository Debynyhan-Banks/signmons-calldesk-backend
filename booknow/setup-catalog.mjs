// Example offers for the private setup screen. Each approved revision references
// the exact template ID. Keep existing versions readable and add a new ID when
// changing customer-facing terms. Times and exclusions are editable suggestions.
function service(id, name, description, durationMinutes, exclusions) {
  return Object.freeze({ id, name, description, durationMinutes, exclusions });
}
function trade(id, label, ...templates) {
  return Object.freeze({ id, label, templates: Object.freeze(templates) });
}

export const trades = Object.freeze([
  trade(
    "hvac",
    "Heating & cooling",
    service(
      "diagnostic-v1",
      "Heating & cooling diagnostic",
      "A technician checks one system and explains the findings.",
      60,
      "Repairs are quoted separately.",
    ),
    service(
      "hvac-tuneup-v1",
      "Seasonal tune-up",
      "A technician inspects one heating or cooling system for the season.",
      75,
      "Replacement parts and repairs are extra.",
    ),
  ),
  trade(
    "pest-control",
    "Pest control",
    service(
      "pest-inspection-v1",
      "Pest inspection",
      "We check the affected areas for signs of pests and discuss treatment options.",
      45,
      "Treatment and repeat visits are separate.",
    ),
    service(
      "termite-inspection-v1",
      "Termite inspection",
      "We look for visible signs of termite activity in accessible areas.",
      60,
      "Treatment and real estate reports are separate.",
    ),
  ),
  trade(
    "tree-service",
    "Tree service",
    service(
      "tree-assessment-v1",
      "Tree assessment",
      "We review the trees you point out from ground level and discuss next steps.",
      45,
      "Tree work, removal and hauling are separate.",
    ),
    service(
      "stump-assessment-v1",
      "Stump assessment",
      "We measure the stumps and check equipment access to the work area.",
      30,
      "Grinding and debris removal are separate.",
    ),
  ),
  trade(
    "plumbing",
    "Plumbing",
    service(
      "plumbing-visit-v1",
      "Plumbing service call",
      "A plumber checks one reported problem and explains repair options.",
      60,
      "Parts and repairs are quoted separately.",
    ),
    service(
      "leak-check-v1",
      "Visible leak inspection",
      "A plumber checks accessible pipes and fixtures near the reported leak.",
      45,
      "Opening walls and underground leak detection are separate.",
    ),
  ),
  trade(
    "electrical",
    "Electrical",
    service(
      "electrical-check-v1",
      "Electrical troubleshooting",
      "An electrician investigates one reported issue and reviews the findings.",
      60,
      "Rewiring, parts and repairs are separate.",
    ),
    service(
      "panel-review-v1",
      "Electrical panel review",
      "We review the existing panel and discuss your planned upgrades.",
      60,
      "Permits and installation are separate.",
    ),
  ),
  trade(
    "landscaping",
    "Landscaping",
    service(
      "lawn-visit-v1",
      "Lawn care consultation",
      "We walk the yard with you and discuss lawn care options.",
      30,
      "Mowing and treatments are separate.",
    ),
    service(
      "garden-visit-v1",
      "Garden design consultation",
      "We review your garden space, priorities and planting preferences.",
      60,
      "Design drawings, plants and installation are separate.",
    ),
  ),
  trade(
    "roofing",
    "Roofing",
    service(
      "roof-review-v1",
      "Roof condition review",
      "We review visible roof concerns and discuss follow-up options.",
      60,
      "Repairs and formal inspection reports are separate.",
    ),
    service(
      "gutter-review-v1",
      "Gutter assessment",
      "We look at visible drainage issues around the home.",
      30,
      "Cleaning and replacement are separate.",
    ),
  ),
  trade(
    "house-cleaning",
    "House cleaning",
    service(
      "cleaning-visit-v1",
      "Standard home cleaning",
      "We clean agreed kitchen and bathroom surfaces and floors in the selected rooms.",
      120,
      "Deep cleaning and appliance interiors are separate.",
    ),
    service(
      "cleaning-walkthrough-v1",
      "Move-out walkthrough",
      "We walk through the rooms and agree on what a move-out clean would cover.",
      30,
      "The cleaning visit is separate.",
    ),
  ),
  trade(
    "appliance-repair",
    "Appliance repair",
    service(
      "appliance-check-v1",
      "Appliance diagnostic",
      "We inspect one appliance and explain the likely repair options.",
      60,
      "Parts and repair labor are separate.",
    ),
    service(
      "laundry-check-v1",
      "Washer or dryer diagnostic",
      "A technician checks one washer or dryer and explains the findings.",
      60,
      "Repairs and vent cleaning are separate.",
    ),
  ),
  trade(
    "garage-doors",
    "Garage doors",
    service(
      "door-check-v1",
      "Garage door service call",
      "We inspect one garage door and review the reported issue.",
      60,
      "Replacement parts and repairs are separate.",
    ),
    service(
      "opener-check-v1",
      "Garage door opener diagnostic",
      "We check one opener and its controls and explain the findings.",
      45,
      "New hardware and installation are separate.",
    ),
  ),
  trade(
    "pressure-washing",
    "Pressure washing",
    service(
      "driveway-visit-v1",
      "Driveway washing",
      "We wash the agreed driveway area at one home.",
      90,
      "Sealing and specialty stain removal are separate.",
    ),
    service(
      "exterior-assessment-v1",
      "Exterior washing assessment",
      "We review the surfaces, access and areas you want cleaned.",
      30,
      "Washing and surface repairs are separate.",
    ),
  ),
]);

export function getTemplate(tradeId, templateId) {
  return trades
    .find((item) => item.id === tradeId)
    ?.templates.find((offer) => offer.id === templateId);
}

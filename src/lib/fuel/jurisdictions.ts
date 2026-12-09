/**
 * Fuel-purchase jurisdictions (FLT-fuel, Wave D): the two-letter codes a
 * fuel receipt or card statement carries. Every US state + DC and the
 * Canadian provinces/territories — the IFTA member set plus the non-member
 * places a car hauler still buys fuel (AK, HI, DC, the territories are
 * accepted so an honest ledger never refuses a real receipt; the IFTA
 * worksheet filters to members itself). ZERO-SERVER-IMPORT.
 */
export const US_JURISDICTIONS = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY",
] as const;
export const CA_JURISDICTIONS = ["AB","BC","MB","NB","NL","NS","NT","NU","ON","PE","QC","SK","YT"] as const;
export const JURISDICTIONS = [...US_JURISDICTIONS, ...CA_JURISDICTIONS] as const;
export type Jurisdiction = (typeof JURISDICTIONS)[number];
const SET: ReadonlySet<string> = new Set(JURISDICTIONS);
export function isJurisdiction(value: string): value is Jurisdiction {
  return SET.has(value);
}
/** IFTA non-members (fuel bought there is still a purchase; never taxable-gallon jurisdictions). */
export const IFTA_NON_MEMBERS: ReadonlySet<string> = new Set(["AK", "HI", "DC", "NT", "NU", "YT"]);

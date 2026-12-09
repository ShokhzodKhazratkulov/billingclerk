/**
 * eBOL v1 (Phase 1b) — the BOL legal text constants: notice line, Section C
 * liability paragraph, origin/delivery agreement statements, EBOL consent, and
 * the full Terms & Conditions page (25 clauses).
 *
 * SOURCE: the owner's (JKX's) existing Ship.Cars BOL PDFs — this is the
 * owner's own document text, transcribed for datapoint parity. Do not "improve"
 * the legal register; org-editable T&C is a later phase (out of scope v1).
 *
 * ZERO SERVER IMPORTS (defect class C-8): imported by the print document
 * ("use client") — constants only, nothing else, ever.
 */

/** Header notice line printed beside "BILL OF LADING". */
export const BOL_NOTICE = "Full Payment Before Release of Car";

/** Section C — the liability paragraph printed above the signature blocks. */
export const SECTION_C_TEXT =
  "Automobiles are designed for road use and may acquire small scratches, scuffs, dents and " +
  "abrasions. The Transporter cannot be liable for minor damage of this nature which is considered " +
  "being the result of normal wear and tear. This inspection is a general overall condition, and is " +
  "not all inclusive. During transport, vehicles and vehicle equipment may cease to operate properly " +
  "through no fault of the Transporter. The Transporter will be responsible for damage directly " +
  "caused by the Driver. The Transporter WILL NOT be responsible for damage NOT caused by the " +
  "Driver. The Driver is NOT responsible for any luggage left in the car.";

/** Origin (pickup) agreement statement — signed by the consignor. */
export const ORIGIN_AGREEMENT_TEXT =
  "I agree with the Driver's assessment of the condition of this vehicle. The driver is not " +
  "performing DOT inspection and driving test. I have read and understand the terms and conditions " +
  "on both sides of this form.";

/** Delivery release statement — signed by the consignee. */
export const DELIVERY_RELEASE_TEXT =
  "The Consignee hereby acknowledges and represents that he or she has received this Vehicle in the " +
  "same condition as it had previously been delivered to the Transporter except as noted above and " +
  "hereby releases the Broker and Transporter from any claims for damage to the Vehicle. Will not " +
  "honor claims made after delivery signature.";

/** Electronic-documentation consent line printed with the T&C. */
export const EBOL_CONSENT_TEXT =
  "By agreeing to the Terms and Conditions you agree to accept the use of electronic documentation, " +
  "including but not limited to Electronic Bill of Lading (EBOL). If you are not the " +
  "Customer/Shipper, you are also affirming that you have been expressly authorized to agree on the " +
  "Customer/Shipper's behalf both to the Terms and Conditions and to the use of electronic " +
  "documentation, including EBOL for this shipment.";

/** Preamble line printed above the numbered clauses. */
export const BOL_TERMS_PREAMBLE =
  "The Transporter will not be responsible for any damage not resulting from transporter negligence.";

/** The 25 Terms & Conditions clauses, in printed order (1-indexed as rendered). */
export const BOL_TERMS: string[] = [
  // 1 — customer verifies vehicle free of contents
  "The Customer verifies that the vehicle is free of contents and that all personal belongings " +
    "have been removed from the vehicle prior to transport.",
  // 2 — no delivery time guaranteed (verbatim)
  "No Delivery time is guaranteed. All delivery dates and times are only estimates of normal " +
    "deliveries (delays may occur). Transporter does not agree to transport shipment in time for " +
    "any particular market or event and will not be responsible for loss or damages occasioned by " +
    "unavoidable delay. There are absolutely no guarantees made, expressed or implied, regarding " +
    "delivery times or dates.",
  // 3 — no auto rental (verbatim)
  "No Auto rental will be honored (for delays, damage or accidents).",
  // 4 — leaking fluids exclusion (verbatim)
  "The transporter will not be responsible for the damage caused by leaking fluids (battery " +
    "acids, brake systems, cooling systems, antifreeze solutions and engine oil) industrial fall " +
    "out and act of GOD.",
  // 5 — tie-down damage exclusion
  "The Transporter will not be responsible for damage caused by tie-downs breaking or tearing " +
    "during transport.",
  // 6 — freezing damage exclusion
  "The Transporter will not be responsible for damage caused by freezing of the vehicle's " +
    "engine, cooling system, batteries or other components. It is the Customer's responsibility " +
    "to ensure adequate antifreeze protection before transport.",
  // 7 — customer prepares vehicle / loose parts responsibility
  "The Customer must prepare the vehicle for transport. All loose parts, fragile or protruding " +
    "accessories, low-hanging spoilers, antennas, mirrors, etc. must be removed and/or properly " +
    "secured. Any part of the vehicle that falls off during transport is the Customer's " +
    "responsibility, including any damage caused thereby to any and all vehicles involved.",
  // 8 — alarm disarm responsibility
  "Any alarm system installed in the vehicle must be disarmed or turned off by the Customer, or " +
    "complete written disarming instructions must be provided to the Transporter. Should an alarm " +
    "sound during transport and no instructions (or inadequate instructions) were provided, the " +
    "Driver may silence the alarm by any reasonable means available.",
  // 9 — mechanical-function exclusions (full list)
  "The Transporter will not be responsible for the mechanical functions of the vehicle, " +
    "including but not limited to: engine, transmission, rear end, motor mounts, drive trains, " +
    "wiring systems, cooling systems, window motors, radios, stereo systems, power, steering, air " +
    "bag, brake cable or brake systems, clutch cable or clutch engine tuning, vehicle " +
    "computerized systems, alarm systems, any switch, alignment or suspension etc., anything that " +
    "is mechanical or electrical.",
  // 10 — exhaust/mufflers exclusion
  "The Transporter will not be responsible for damage to exhaust systems or mufflers.",
  // 11 — convertible tops exclusion
  "The Transporter will not be responsible for convertible tops, boots, caps or any other soft " +
    "tops, or for damage caused by them, where such tops are loose, torn or show visible wear.",
  // 12 — designated agent at pickup/delivery
  "The Customer or their designated agent must be present at both pickup and delivery to sign " +
    "this Bill of Lading and vehicle condition report. Any person the Customer designates acts " +
    "with full authority on the Customer's behalf.",
  // 13 — payment ready at delivery
  "Full payment must be ready at the time of delivery, in cash or certified funds, unless other " +
    "arrangements have been made in advance. The vehicle will not be released until payment in " +
    "full is received.",
  // 14 — storage at customer expense if unable to accept
  "If the Customer or their agent is unable or unavailable to accept delivery for any reason, " +
    "the vehicle may be placed in storage at the Customer's expense; any storage, redelivery or " +
    "additional transportation charges will be the Customer's responsibility.",
  // 15 — $100 inoperative charge
  "An additional charge of $100.00 will apply if the vehicle is or becomes inoperative during " +
    "transport.",
  // 16 — customer insurance primary
  "This transport is subject to the terms and conditions of the Transporter's insurance " +
    "coverage. In the event of a claim, the Customer's own vehicle insurance shall be primary; " +
    "the Transporter's insurance is secondary.",
  // 17 — claims settled at actual cost
  "Any claim for damage will be settled at the actual cost of repair of the damage.",
  // 18 — only contract / claims to transporter
  "This Bill of Lading and its terms and conditions constitute the entire agreement between the " +
    "parties and supersede all prior oral or written statements. All claims must be made directly " +
    "to the Transporter.",
  // 19 — exceptions noted at delivery, 15-day written claims, Pennsylvania venue
  "Any and all exceptions or damage must be noted on this Bill of Lading at the time of " +
    "delivery, regardless of weather, lighting or visibility conditions. All claims must be " +
    "submitted in writing within 15 days of delivery. Any dispute arising under this agreement " +
    "shall be brought in the municipal court of the state of Pennsylvania.",
  // 20 — vehicle may be driven due to location; fuel reimbursed on request
  "Due to pickup or delivery location restrictions, the vehicle may need to be driven to or from " +
    "a suitable loading area. Fuel used will be reimbursed upon the Customer's request.",
  // 21 — personal property over 50 lbs, $100 per extra 50 lbs
  "Personal property left in the vehicle must not exceed 50 lbs. Personal property in excess of " +
    "50 lbs will incur an additional charge of $100.00 per each additional 50 lbs. The " +
    "Transporter is not liable for personal property left in the vehicle.",
  // 22 — police-confiscated items
  "The Transporter is not responsible for any items confiscated by police or other government " +
    "authorities. Any fines, fees or costs arising from such confiscation are the Customer's " +
    "responsibility.",
  // 23 — toll transponders
  "The Customer must remove or disable any toll transponders before transport. Toll charges " +
    "incurred by a transponder left in the vehicle are the Customer's responsibility.",
  // 24 — severe weather exclusion
  "The Transporter will not be responsible for damage caused by severe weather, including but " +
    "not limited to hail, storms, flooding or other acts of nature.",
  // 25 — too-dirty-to-inspect clause
  "If the vehicle is too dirty to perform a proper inspection at pickup, the Transporter cannot " +
    "be held responsible for damage that could not be observed due to the condition of the " +
    "vehicle; the inspection is limited accordingly and exceptions may be noted at delivery.",
];

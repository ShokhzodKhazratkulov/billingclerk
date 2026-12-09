import type { CodPromptResponse } from '@/lib/finance-schemas';
import { cents } from './format';
import { demoActivityEvents as activityEventsForLoad } from './fixtures-activity';
import type {
  AppRole,
  MobileLoad,
  MobileProfile,
  OperationsActivityEvent,
  OperationsConversation,
  OperationsMessage,
  TeamMember,
} from './types';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-07-25T13:00:00.000Z');
const iso = (offset: number) => new Date(now.getTime() + offset * DAY).toISOString();

export const demoLoads: MobileLoad[] = [
  {
    id: 'load-001',
    loadNumber: 'BC-10482',
    status: 'InTransit',
    origin: 'Manheim, PA',
    destination: 'Raleigh, NC',
    originAddress: '1190 Lancaster Road, Manheim, PA 17545',
    destinationAddress: '2150 Capital Boulevard, Raleigh, NC 27604',
    originContact: '(717) 665-3571',
    destinationContact: '(919) 555-0142',
    originLat: 40.1637,
    originLng: -76.3946,
    destLat: 35.8324,
    destLng: -78.6082,
    pickupDate: iso(-1),
    deliveryDate: null,
    promisedDeliveryDate: iso(0),
    vehicleInfo: '2024 BMW X5',
    vehicleColor: 'Alpine White',
    vehicleType: 'SUV',
    // Invented VINs, whole. `validate-vin` compares locally in demo mode, and
    // the driver's surfaces now render the full 17 characters — so this fixture
    // reaches the same display path production does, which is the only way a
    // demo run or a Simulator pass proves anything about it (C-26).
    vin: '5UXCR6C04R9R10482',
    vinLast6: 'R10482',
    vehicles: [
      {
        id: 'vehicle-001',
        vehicleInfo: '2024 BMW X5',
        rawVin: '5UXCR6C04R9R10482',
        vehicleColor: 'Alpine White',
        vinLast6: 'R10482',
      },
    ],
    customerName: 'Acme Auto Logistics',
    pickupNotes: 'Use Gate 4. Ask for Elena at release.',
    deliveryNotes: 'Dealer receiving closes at 5:00 PM.',
    specialInstructions: 'Call 30 minutes before arrival.',
    delayReason: null,
    driver: { id: 'driver-001', name: 'Marcus Reed', phone: '(717) 555-0198' },
    isCod: false,
    driverPayCents: cents(58500),
    codAmountCents: null,
    grossRateCents: cents(90000),
    invoiceStatus: 'Pending',
    dueDate: iso(7),
    paidAmountCents: null,
    inspection: {
      id: 'inspection-001',
      status: 'PickupSigned',
      pickupSignedAt: iso(-1),
      deliverySignedAt: null,
    },
    workflow: {
      state: 'InTransit',
      nextCommand: 'arrive-delivery',
      nextActionLabel: 'Mark delivery arrival',
      completedSteps: 5,
      totalSteps: 8,
      vehicleId: 'vehicle-001',
    },
  },
  {
    id: 'load-002',
    loadNumber: 'BC-10491',
    status: 'Pending',
    origin: 'Newark, NJ',
    destination: 'Richmond, VA',
    originAddress: '51 Port Street, Newark, NJ 07114',
    destinationAddress: '901 Commerce Road, Richmond, VA 23224',
    originContact: '(973) 555-0174',
    destinationContact: '(804) 555-0120',
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: iso(0),
    deliveryDate: null,
    promisedDeliveryDate: iso(1),
    vehicleInfo: '2023 Porsche Taycan',
    vehicleColor: 'Jet Black',
    vehicleType: 'Sedan',
    vin: 'WP0AA2Y10PSA10491',
    vinLast6: 'A10491',
    vehicles: [
      {
        id: 'vehicle-002',
        vehicleInfo: '2023 Porsche Taycan',
        rawVin: 'WP0AA2Y10PSA10491',
        vehicleColor: 'Jet Black',
        vinLast6: 'A10491',
      },
    ],
    customerName: 'Northstar Remarketing',
    pickupNotes: 'Vehicle is in the EV staging lane.',
    deliveryNotes: null,
    specialInstructions: 'Enclosed transport requested.',
    delayReason: null,
    driver: { id: 'driver-001', name: 'Marcus Reed', phone: '(717) 555-0198' },
    isCod: true,
    driverPayCents: cents(74750),
    codAmountCents: cents(115000),
    grossRateCents: cents(115000),
    invoiceStatus: 'Pending',
    dueDate: null,
    paidAmountCents: null,
    inspection: null,
    workflow: {
      state: 'Assigned',
      nextCommand: 'acknowledge',
      nextActionLabel: 'Acknowledge assignment',
      completedSteps: 0,
      totalSteps: 8,
      vehicleId: null,
    },
  },
  {
    id: 'load-003',
    loadNumber: 'BC-10476',
    status: 'Pending',
    origin: 'Baltimore, MD',
    destination: 'Charlotte, NC',
    originAddress: '201 Broening Highway, Baltimore, MD 21224',
    destinationAddress: '6010 Equipment Drive, Charlotte, NC 28269',
    originContact: '(410) 555-0164',
    destinationContact: '(704) 555-0155',
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: iso(1),
    deliveryDate: null,
    promisedDeliveryDate: iso(2),
    vehicleInfo: '2025 Ford F-150',
    vehicleColor: 'Carbonized Gray',
    vehicleType: 'Pickup',
    vin: '1FTFW5L82SFA10476',
    vinLast6: 'A10476',
    vehicles: [],
    customerName: 'Blue Ridge Motors',
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: 'Text dispatch after release.',
    delayReason: 'Auction release pending',
    driver: { id: 'driver-002', name: 'Nina Alvarez', phone: '(443) 555-0139' },
    isCod: false,
    driverPayCents: cents(52000),
    codAmountCents: null,
    grossRateCents: cents(80000),
    invoiceStatus: 'Pending',
    dueDate: iso(9),
    paidAmountCents: null,
    inspection: null,
    workflow: {
      state: 'Assigned',
      nextCommand: 'acknowledge',
      nextActionLabel: 'Acknowledge assignment',
      completedSteps: 0,
      totalSteps: 8,
      vehicleId: null,
    },
  },
  {
    id: 'load-004',
    loadNumber: 'BC-10455',
    status: 'Delivered',
    origin: 'Fairfax, VA',
    destination: 'Savannah, GA',
    originAddress: '4000 Legato Road, Fairfax, VA 22033',
    destinationAddress: '5 Gateway Boulevard, Savannah, GA 31419',
    originContact: '(703) 555-0108',
    destinationContact: '(912) 555-0181',
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: iso(-4),
    deliveryDate: iso(-2),
    promisedDeliveryDate: iso(-2),
    vehicleInfo: '2022 Mercedes-Benz GLE',
    vehicleColor: 'Obsidian Black',
    vehicleType: 'SUV',
    vin: '4JGFB4KB7NA10455',
    vinLast6: 'A10455',
    vehicles: [],
    customerName: 'Coastal Dealer Services',
    pickupNotes: null,
    deliveryNotes: 'Delivered to service lane.',
    specialInstructions: null,
    delayReason: null,
    driver: { id: 'driver-003', name: 'Owen Brooks', phone: '(202) 555-0189' },
    isCod: false,
    driverPayCents: cents(68250),
    codAmountCents: null,
    grossRateCents: cents(105000),
    invoiceStatus: 'Overdue',
    dueDate: iso(-1),
    paidAmountCents: null,
    inspection: {
      id: 'inspection-004',
      status: 'Completed',
      pickupSignedAt: iso(-4),
      deliverySignedAt: iso(-2),
    },
    workflow: {
      state: 'Completed',
      nextCommand: null,
      nextActionLabel: null,
      completedSteps: 8,
      totalSteps: 8,
      vehicleId: null,
    },
  },
  // THE MULTI-VEHICLE FIXTURE. Every demo load above carries at most one car,
  // which is why a whole Simulator matrix ran green over a multi-vehicle gate
  // that had no path a driver could take. A guard is only verified by a fixture
  // holding MORE THAN ONE of whatever the guard counts, so this load sits in
  // the exact state that used to dead-end: VIN verified and one of three cars
  // signed, with the other two still owed evidence.
  {
    id: 'load-005',
    loadNumber: 'BC-10508',
    status: 'Pending',
    origin: 'Manheim, PA',
    destination: 'Columbus, OH',
    originAddress: '1190 Lancaster Road, Manheim, PA 17545',
    destinationAddress: '3800 Groveport Road, Columbus, OH 43207',
    originContact: '(717) 665-3571',
    destinationContact: '(614) 555-0177',
    originLat: 40.1637,
    originLng: -76.3946,
    destLat: 39.8734,
    destLng: -82.9463,
    pickupDate: iso(0),
    deliveryDate: null,
    promisedDeliveryDate: iso(2),
    vehicleInfo: '4 vehicles',
    vehicleColor: null,
    vehicleType: null,
    vin: null,
    vinLast6: null,
    vehicles: [
      {
        id: 'vehicle-005a',
        vehicleInfo: '2020 Chevrolet Malibu',
        rawVin: '1G1ZD5ST8LF051234',
        vehicleColor: 'Summit White',
        vinLast6: '051234',
      },
      {
        id: 'vehicle-005b',
        vehicleInfo: '2018 Ford Fusion',
        rawVin: '3FA6P0H74JR147890',
        vehicleColor: 'Magnetic Gray',
        vinLast6: '147890',
      },
      {
        id: 'vehicle-005c',
        vehicleInfo: '2003 Toyota Sequoia',
        rawVin: '5TDZA23C13S062145',
        vehicleColor: 'Desert Sand',
        vinLast6: '062145',
      },
      // Released by dispatch, so the manifest's fourth state renders too. The
      // Simulator matrix has to see evidence-ready, needs-evidence, reported
      // and released on one screen or three of them go unverified.
      {
        id: 'vehicle-005d',
        vehicleInfo: '2016 Honda CR-V',
        rawVin: '2HKRM4H75GH618832',
        vehicleColor: 'Modern Steel',
        vinLast6: '618832',
        exception: {
          id: 'exception-005d',
          vehicleId: 'vehicle-005d',
          code: 'VehicleMissing',
          status: 'Acknowledged',
          summary: 'Not at this facility',
          reportedAt: iso(0),
          waivedAt: iso(0),
          waiveReason: 'Auction will release it on the next run',
        },
      },
    ],
    customerName: 'Keystone Auto Group',
    pickupNotes: 'Three units staged in row F. Release numbers at Gate 3.',
    deliveryNotes: null,
    specialInstructions: null,
    delayReason: null,
    driver: { id: 'driver-001', name: 'Marcus Reed', phone: '(717) 555-0198' },
    isCod: false,
    driverPayCents: cents(121000),
    codAmountCents: null,
    grossRateCents: cents(186000),
    invoiceStatus: 'Pending',
    dueDate: iso(12),
    paidAmountCents: null,
    inspection: {
      id: 'inspection-005a',
      status: 'PickupSigned',
      vehicleId: 'vehicle-005a',
      pickupSignedAt: iso(0),
      deliverySignedAt: null,
    },
    inspections: [
      {
        id: 'inspection-005a',
        status: 'PickupSigned',
        vehicleId: 'vehicle-005a',
        pickupSignedAt: iso(0),
        deliverySignedAt: null,
      },
    ],
    workflow: {
      state: 'VinVerified',
      nextCommand: 'confirm-pickup-inspection',
      nextActionLabel: 'Confirm pickup inspection',
      completedSteps: 3,
      totalSteps: 8,
      vehicleId: 'vehicle-005a',
    },
  },
];

const roleNames: Record<AppRole, string> = {
  owner: 'Avery Morgan',
  admin: 'Jordan Kim',
  dispatcher: 'Sam Torres',
  accountant: 'Priya Shah',
  driver: 'Marcus Reed',
  readonly: 'Taylor Grant',
};

export function demoProfile(role: AppRole): MobileProfile {
  return {
    id: `demo-${role}`,
    name: roleNames[role],
    email: `${role}@signal-lane.demo`,
    organizationId: 'demo-signal-lane',
    organizationName: 'Signal Lane Transport',
    role,
    driverId: role === 'driver' ? 'driver-001' : null,
    driverAvailability:
      role === 'driver'
        ? { status: 'Available', note: null, updatedAt: null }
        : null,
    // M-20/M-40: every demo profile carried `[]`, so `useOperations`'s
    // `messages.view` gate never enabled the inbox query and the Inbox tab
    // showed "Loading conversations" forever — not empty, not errored, just
    // permanently pending. Inbox is where dispatcher and driver actually
    // meet (`nativeTabsForRole` only shows the tab to those two roles), so
    // only they need the capability the tab's own screen checks for.
    capabilities:
      role === 'driver' || role === 'dispatcher' ? ['messages.view'] : [],
    mapboxPublicToken: null,
  };
}

// The demo DRIVER ROSTER lives in `@/domain/fixtures-drivers` — split out at
// the 600-LOC ratchet, and deliberately NOT re-exported from here: it imports
// `demoLoads` from this module, so a re-export would close an import cycle
// through the app's largest fixture file.

export function visibleDemoLoads(role: AppRole): MobileLoad[] {
  return role === 'driver'
    ? demoLoads.filter((load) => load.driver?.id === 'driver-001')
    : demoLoads;
}

export const demoTeam: TeamMember[] = [
  { id: 'driver-001', name: 'Marcus Reed', role: 'Driver · Unit 17', status: 'active', detail: 'I-95 S · checked in 8m ago' },
  { id: 'driver-002', name: 'Nina Alvarez', role: 'Driver · Unit 24', status: 'attention', detail: 'Release delay · Baltimore' },
  { id: 'driver-003', name: 'Owen Brooks', role: 'Driver · Unit 09', status: 'active', detail: 'Delivered · Savannah' },
  { id: 'dispatcher-001', name: 'Sam Torres', role: 'Dispatcher', status: 'active', detail: '6 loads on board' },
  { id: 'accountant-001', name: 'Priya Shah', role: 'Accountant', status: 'offline', detail: 'Last active 42m ago' },
];

/**
 * M-20/M-40: the Inbox tab's "Loading conversations" never settled in demo
 * because `useOperations` had no query to run (`demoProfile`'s capabilities
 * were `[]`) and, before this fixture existed, nothing to fall back to
 * either. Two conversations dispatch would plausibly start about the two
 * demo loads a tester actually opens (BC-10482, BC-10491), and one the demo
 * driver persona (`driver-001`, Marcus Reed) started about the delayed load
 * (BC-10476, `delayReason: 'Auction release pending'` above) — so switching
 * to the driver role and opening it renders the message as "mine".
 */
export function demoConversations(): OperationsConversation[] {
  return [
    {
      id: 'demo-conversation-1',
      loadId: 'load-001',
      loadNumber: 'BC-10482',
      driverId: 'driver-001',
      driverName: 'Marcus Reed',
      subject: 'Pickup at Manheim confirmed',
      lastMessageAt: iso(-1),
      messages: [
        {
          id: 'demo-message-1a',
          authorUserId: 'demo-dispatcher',
          authorDriverId: null,
          authorRole: 'dispatcher',
          authorName: 'Sam Torres',
          body: 'Gate 4 is confirmed for BC-10482 — Elena has the release ready whenever you arrive.',
          createdAt: iso(-1),
        },
      ],
    },
    {
      id: 'demo-conversation-2',
      loadId: 'load-002',
      loadNumber: 'BC-10491',
      driverId: 'driver-001',
      driverName: 'Marcus Reed',
      subject: 'COD amount for BC-10491',
      lastMessageAt: iso(0),
      messages: [
        {
          id: 'demo-message-2a',
          authorUserId: 'demo-dispatcher',
          authorDriverId: null,
          authorRole: 'dispatcher',
          authorName: 'Sam Torres',
          body: 'BC-10491 collects $1,150 COD at delivery — confirm with the customer before you release the keys.',
          createdAt: iso(0),
        },
      ],
    },
    {
      id: 'demo-conversation-3',
      loadId: 'load-003',
      loadNumber: 'BC-10476',
      driverId: 'driver-001',
      driverName: 'Marcus Reed',
      subject: 'Auction release delay',
      lastMessageAt: iso(0),
      messages: [
        {
          id: 'demo-message-3a',
          authorUserId: 'demo-driver',
          authorDriverId: 'driver-001',
          authorRole: 'driver',
          authorName: 'Marcus Reed',
          body: 'Still waiting on Baltimore to release BC-10476 — any update from the auction?',
          createdAt: iso(0),
        },
      ],
    },
  ];
}

/**
 * The demo `sendMessage` result: appends `message` to whichever conversation
 * matches `loadId` (or `driverId`, for a load-less message), or opens a new
 * one when nothing matches. Pure — `useOperations` owns the timestamp/id
 * generation and the `useState` this feeds; kept here so the merge itself is
 * assertable without a renderer.
 */
export function appendDemoMessage(
  conversations: OperationsConversation[],
  message: OperationsMessage,
  target: { driverId?: string; loadId?: string }
): OperationsConversation[] {
  const matchIndex = conversations.findIndex((conversation) =>
    target.loadId
      ? conversation.loadId === target.loadId
      : conversation.driverId === target.driverId
  );
  if (matchIndex === -1) {
    const created: OperationsConversation = {
      id: `demo-conversation-${message.id}`,
      loadId: target.loadId ?? null,
      loadNumber: null,
      driverId: target.driverId ?? 'driver-001',
      driverName: message.authorName,
      subject: message.body.slice(0, 48),
      lastMessageAt: message.createdAt,
      messages: [message],
    };
    return [...conversations, created];
  }
  return conversations.map((conversation, index) =>
    index === matchIndex
      ? {
          ...conversation,
          lastMessageAt: message.createdAt,
          messages: [...conversation.messages, message],
        }
      : conversation
  );
}

/**
 * M-20/M-40: load detail's ACTIVITY section rendered an amber "History
 * unavailable · tap refresh" TRANSPORT-ERROR tone for a demo-empty list
 * (M-10), so this fixture exists to give the section an honest demo history
 * instead of a fabricated error.
 *
 * 2026-09-08: it used to return THREE CONSTANT ROWS for every load — see
 * `fixtures-activity.ts` for the defect and the generator that replaced them.
 * The `loadId` signature is kept because `lib/operations.ts` calls it with an
 * id; a load the fixture does not know gets an empty feed rather than another
 * load's history.
 */
export function demoActivityEvents(loadId: string): OperationsActivityEvent[] {
  const load = demoLoads.find((candidate) => candidate.id === loadId);
  return load ? activityEventsForLoad(load) : [];
}

/**
 * M-41: `fetchCodPrompt` fired a LIVE network call in demo mode (the stop
 * closeout screen's COD gate `enabled`s on `load.isCod`, and demo's
 * `authenticationKey` is the non-null string `'demo'`) — the one demo screen
 * that reached real infra. `load-002` (BC-10491) is the fixture's one COD
 * load, so it is what this answers for; any other id gets an honest
 * `isCod: false` prompt rather than a thrown "load not found".
 */
export function demoCodPrompt(loadId: string): CodPromptResponse {
  const load = demoLoads.find((candidate) => candidate.id === loadId);
  return {
    prompt: {
      loadId,
      loadNumber: load?.loadNumber ?? null,
      customerName: load?.customerName ?? null,
      isCod: load?.isCod ?? false,
      maxCollectibleCents: load?.codAmountCents ?? 0,
      existing: null,
      canReport: true,
    },
  };
}

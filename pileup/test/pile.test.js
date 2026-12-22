'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  applyKeepApart,
  applyPutTogether,
  enrichPilesWithSent,
  pileTickets,
  tokenize,
} = require('../src/lib/pile');

const base = Date.parse('2026-12-20T12:00:00.000Z');
const hoursAgo = (h) => new Date(base - h * 60 * 60 * 1000).toISOString();
const daysAgo = (d) => new Date(base - d * 24 * 60 * 60 * 1000).toISOString();

const makeTicket = (key, summary, description = '', created = hoursAgo(1), personId = key) => ({
  key,
  id: key,
  summary,
  _description: description,
  created,
  person: { id: personId, name: personId, first: personId, avatar: null },
});

const VPN_TICKETS = [
  makeTicket('OPS-1', "VPN won't connect", 'The VPN client hangs at connecting since 9am.', hoursAgo(0.5), 'u1'),
  makeTicket('OPS-2', 'Cannot connect to VPN', 'Error 809 when trying to connect to the office VPN.', hoursAgo(0.8), 'u2'),
  makeTicket('OPS-3', 'VPN keeps dropping', 'My VPN disconnects every two minutes and will not reconnect.', hoursAgo(1.0), 'u3'),
  makeTicket('OPS-4', 'VPN connection failing', 'Getting connection failed on the corporate VPN from home.', hoursAgo(1.2), 'u4'),
  makeTicket('OPS-5', 'VPN down for remote team', 'Nobody on my team can connect to VPN this morning.', hoursAgo(1.4), 'u5'),
  makeTicket('OPS-6', 'Unable to connect VPN client', 'VPN client times out before login completes.', hoursAgo(1.6), 'u6'),
  makeTicket('OPS-7', 'Office VPN not connecting', 'Tried restarting laptop, VPN still fails to connect.', hoursAgo(1.9), 'u7'),
  makeTicket('OPS-8', 'VPN login timeout', 'VPN hangs on connecting and then drops with timeout error.', hoursAgo(2.0), 'u8'),
  makeTicket('OPS-9', 'VPN disconnected and stuck', 'Lost VPN connection and now it refuses to connect again.', hoursAgo(2.3), 'u9'),
  makeTicket('OPS-10', 'No VPN access today', 'Cannot reach internal tools because VPN will not connect.', hoursAgo(2.5), 'u10'),
  makeTicket('OPS-11', 'VPN outage from home', 'Remote VPN connection drops immediately after signing in.', hoursAgo(2.8), 'u11'),
  makeTicket('OPS-12', 'VPN still failing to connect', 'Second try: VPN client keeps failing with timeout.', hoursAgo(3.0), 'u1'),
];

const UNRELATED_TICKETS = [
  makeTicket('OPS-101', 'New laptop please', 'My hinge broke and I need a replacement laptop.', hoursAgo(0.6)),
  makeTicket('OPS-102', 'Printer on floor 3 jams', 'The hallway printer eats paper on duplex jobs.', hoursAgo(0.7)),
  makeTicket('OPS-103', 'Guest wifi for visitor', 'Need temporary guest wireless password for Friday.', hoursAgo(0.9)),
  makeTicket('OPS-104', 'Access to the design folder', 'Please grant read permissions to the shared design drive.', hoursAgo(1.1)),
  makeTicket('OPS-105', 'Badge stopped working at lobby', 'Door reader blinks red on my keycard.', hoursAgo(1.3)),
  makeTicket('OPS-106', 'Order standing desk converter', 'Ergonomic request approved by manager.', hoursAgo(1.5)),
  makeTicket('OPS-107', 'Conference room TV has no audio', 'HDMI cable in room B only sends video.', hoursAgo(1.7)),
  makeTicket('OPS-108', 'Add contractor to Slack', 'Start date is Monday for the QA contractor.', hoursAgo(1.8)),
  makeTicket('OPS-109', 'Monitor flicker on USB-C dock', 'External display blinks when charging.', hoursAgo(2.1)),
  makeTicket('OPS-110', 'Keyboard spacebar stuck', 'Need a replacement mechanical keyboard.', hoursAgo(2.2)),
  makeTicket('OPS-111', 'Parking pass renewal', 'My monthly garage permit expires next week.', hoursAgo(2.4)),
  makeTicket('OPS-112', 'Software license for Figma', 'Need editor seat approved for product work.', hoursAgo(2.6)),
  makeTicket('OPS-113', 'Coffee machine leaking', 'Breakroom espresso unit drips onto the counter.', hoursAgo(2.7)),
  makeTicket('OPS-114', 'Update payroll direct deposit', 'Changed bank account last Friday.', hoursAgo(2.9)),
  makeTicket('OPS-115', 'Shipping label for return', 'Need FedEx pickup for old headset.', hoursAgo(3.1)),
  makeTicket('OPS-116', 'Calendar room booking conflict', 'Boardroom shows double booked on Tuesday.', hoursAgo(3.2)),
  makeTicket('OPS-117', 'Headset microphone crackling', 'Callers say audio sounds robotic.', hoursAgo(3.4)),
  makeTicket('OPS-118', 'Install Xcode on build machine', 'Developer needs latest command line tools.', hoursAgo(3.5)),
  makeTicket('OPS-119', 'Reset MFA hardware token', 'Lost physical security key during travel.', hoursAgo(3.6)),
  makeTicket('OPS-120', 'Air conditioning too cold', 'Zone 4 thermostat reads 63 degrees.', hoursAgo(3.8)),
];

test('12 VPN tickets + 20 unrelated form one clean pile with at least 10 VPN tickets', () => {
  const piles = pileTickets([...VPN_TICKETS, ...UNRELATED_TICKETS]);
  assert.equal(piles.length, 1, `Expected 1 pile, got ${piles.length}: ${JSON.stringify(piles)}`);
  const [pile] = piles;
  const vpnKeys = new Set(VPN_TICKETS.map((t) => t.key));
  const unrelatedHits = pile.keys.filter((k) => !vpnKeys.has(k));
  assert.deepEqual(unrelatedHits, [], 'No unrelated ticket may enter the VPN pile');
  assert.ok(pile.keys.length >= 10, `Expected >= 10 VPN tickets in pile, got ${pile.keys.length}`);
  assert.ok(pile.words.length > 0 && pile.words.length <= 4);
  assert.ok(pile.title.length > 0);
  // Same person (u1) filed OPS-1 and OPS-12: both tickets remain in the pile.
  assert.ok(pile.keys.includes('OPS-1') && pile.keys.includes('OPS-12'));
});

test('two outages at once (email down, VPN down) stay two separate piles', () => {
  const tickets = [
    makeTicket('OPS-1', 'VPN will not connect', 'VPN client fails with timeout.', hoursAgo(1)),
    makeTicket('OPS-2', 'VPN connection dropping', 'VPN disconnects immediately.', hoursAgo(1.2)),
    makeTicket('OPS-3', 'Cannot connect to VPN', 'VPN outage for remote staff.', hoursAgo(1.4)),
    makeTicket('OPS-4', 'VPN failing to connect', 'Office VPN unreachable.', hoursAgo(1.6)),
    makeTicket('OPS-21', 'Email is down', 'Outlook cannot send or receive email.', hoursAgo(1.1)),
    makeTicket('OPS-22', 'Email server timeout', 'Inbox stopped syncing new email.', hoursAgo(1.3)),
    makeTicket('OPS-23', 'Cannot send email', 'Email bounces and inbox is down.', hoursAgo(1.5)),
    makeTicket('OPS-24', 'Outgoing email failing', 'Webmail and desktop email are down.', hoursAgo(1.7)),
    ...UNRELATED_TICKETS.slice(0, 6),
  ];

  const piles = pileTickets(tickets);
  assert.equal(piles.length, 2, `Expected 2 piles, got ${piles.length}`);
  const keyGroups = piles.map((p) => new Set(p.keys));
  const vpnPile = keyGroups.find((s) => s.has('OPS-1'));
  const emailPile = keyGroups.find((s) => s.has('OPS-21'));
  assert.ok(vpnPile && emailPile && vpnPile !== emailPile);
  assert.ok(['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'].every((k) => vpnPile.has(k)));
  assert.ok(['OPS-21', 'OPS-22', 'OPS-23', 'OPS-24'].every((k) => emailPile.has(k)));
});

test('empty desk returns no piles', () => {
  assert.deepEqual(pileTickets([]), []);
});

test('every ticket identical produces one pile with all tickets', () => {
  const tickets = Array.from({ length: 5 }, (_, i) =>
    makeTicket(`OPS-${i + 1}`, 'VPN is down', 'Cannot connect to VPN.', hoursAgo(i * 0.5)),
  );
  const piles = pileTickets(tickets);
  assert.equal(piles.length, 1);
  assert.equal(piles[0].keys.length, 5);
  assert.equal(piles[0].score, 1);
});

test('Spanish tickets group cleanly by shared accented/unaccented terms', () => {
  const tickets = [
    makeTicket('OPS-1', 'La VPN no conecta', 'Error de conexión al entrar desde casa.', hoursAgo(1)),
    makeTicket('OPS-2', 'No puedo conectar a la VPN', 'La conexion VPN falla todo el tiempo.', hoursAgo(1.2)),
    makeTicket('OPS-3', 'VPN caída sin conexión', 'El cliente VPN se desconecta solo.', hoursAgo(1.4)),
    makeTicket('OPS-4', 'Falla conexión VPN remota', 'No hay conexion por VPN esta mañana.', hoursAgo(1.6)),
    makeTicket('OPS-10', 'Necesito una silla nueva', 'El respaldo de la oficina está roto.', hoursAgo(1.1)),
    makeTicket('OPS-11', 'Impresora atascada piso 2', 'Se queda sin papel cada hora.', hoursAgo(1.3)),
  ];
  const piles = pileTickets(tickets);
  assert.equal(piles.length, 1);
  assert.deepEqual([...piles[0].keys].sort(), ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4']);
});

test('tickets more than 7 days apart are not piled together', () => {
  const tickets = [
    makeTicket('OPS-1', 'VPN outage', 'VPN client fails.', daysAgo(0)),
    makeTicket('OPS-2', 'VPN outage', 'VPN client fails.', daysAgo(10)),
    makeTicket('OPS-3', 'VPN outage', 'VPN client fails.', daysAgo(20)),
  ];
  assert.deepEqual(pileTickets(tickets), []);
});

test('tokenizer keeps error codes and drops ordinary numbers', () => {
  const stems = tokenize('Printer floor 3 failed with error 809 and err502 on 2026').map((t) => t.stem);
  assert.ok(stems.includes('809'));
  assert.ok(stems.includes('err502'));
  assert.ok(!stems.includes('3'));
  assert.ok(!stems.includes('2026'));
});

test('keepApart and putTogether override automatic piles', () => {
  const tickets = [
    makeTicket('OPS-1', 'VPN down', 'Cannot connect to VPN.', hoursAgo(1)),
    makeTicket('OPS-2', 'VPN down', 'Cannot connect to VPN.', hoursAgo(1.1)),
    makeTicket('OPS-3', 'VPN down', 'Cannot connect to VPN.', hoursAgo(1.2)),
    makeTicket('OPS-4', 'VPN down', 'Cannot connect to VPN.', hoursAgo(1.3)),
    makeTicket('OPS-99', 'Badge reader broken', 'Lobby door wont open.', hoursAgo(1.4)),
  ];

  const apartRules = applyKeepApart({}, ['OPS-1', 'OPS-2']);
  const afterApart = pileTickets(tickets, apartRules);
  assert.equal(afterApart.length, 1);
  assert.ok(!(afterApart[0].keys.includes('OPS-1') && afterApart[0].keys.includes('OPS-2')));

  const togetherRules = applyPutTogether(apartRules, ['OPS-1', 'OPS-99']);
  const afterTogether = pileTickets(tickets, togetherRules);
  const with99 = afterTogether.find((p) => p.keys.includes('OPS-99'));
  assert.ok(with99 && with99.keys.includes('OPS-1'));
});

test('enrichPilesWithSent marks sentTo and fresh tickets after last send', () => {
  const tickets = [
    makeTicket('OPS-1', 'VPN down', 'VPN fails.', hoursAgo(3)),
    makeTicket('OPS-2', 'VPN down', 'VPN fails.', hoursAgo(2.5)),
    makeTicket('OPS-3', 'VPN down', 'VPN fails.', hoursAgo(0.2)),
  ];
  const piles = pileTickets(tickets);
  const enriched = enrichPilesWithSent(piles, tickets, [
    { id: 's1', at: hoursAgo(1), done: ['OPS-1', 'OPS-2'], undone: false },
  ]);
  assert.deepEqual(enriched[0].sentTo, ['OPS-1', 'OPS-2']);
  assert.deepEqual(enriched[0].fresh, ['OPS-3']);
});

test('one outage described in different words is one pile, with loose ones only suggested', () => {
  const at = (min) => new Date(Date.UTC(2026, 11, 21, 9, min)).toISOString();
  const list = [
    ['VPN will not connect this morning', 'It spins for a minute and then says connection timed out.'],
    ["Can't get on the VPN", 'Says "timed out" every time. Restarted twice already.'],
    ['vpn down??', 'cannot connect, it was fine last night'],
    ['VPN error 809', 'Error 809 when connecting to the VPN from home.'],
    ['VPN not working from home', 'Connecting... then nothing. My password is fine because email works.'],
    ['VPN connection timed out', 'Same message three times. Need it for payroll today.'],
    ['Remote access broken, VPN times out', 'I am travelling and can not get in to anything.'],
    ['Need the VPN to submit my hours and it will not connect', 'tried wifi and phone hotspot'],
    ['VPN disconnects right away', 'It connects for a second, then error 809.'],
    ['Printer on floor 2 jams on every page', 'Tray 2. Paper is new.'],
    ['Email signature shows my old job title', 'Changed roles last month.'],
    ['Please order a second monitor', '27 inch if possible, for the desk by the window.'],
    ['Need access to the finance dashboard', 'Month end reports are mine from now on.'],
    ['Need access to the design folder', 'New on the web team.'],
  ].map(([summary, description], i) => ({
    key: `ITS-${i + 1}`, id: String(i + 1), summary, description, created: at(i),
  }));
  const piles = pileTickets(list);
  const seen = piles.map((p) => p.keys.join()).join(' / ');
  assert.equal(piles.length, 1, seen);
  const together = [...piles[0].keys, ...piles[0].maybe];
  assert.equal(together.length, 9, `VPN tickets found: ${together}`);
  assert.ok(together.every((k) => Number(k.slice(4)) <= 9), 'nothing unrelated');
  assert.ok(piles[0].keys.length >= 7, `sure ones: ${piles[0].keys}`);
});

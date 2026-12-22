'use strict';

// A second demo shelf for things that have no length: an IT supply closet.
// Same bins, same Jira ticket, same count. No pipe math applies to it.

const CLOSET_BINS = [
  ['IT-01', 'Laptop', 3],
  ['IT-02', 'Dock', 1],
  ['IT-03', 'Charger', 3],
  ['IT-04', 'Mouse', 5],
  ['IT-05', 'Headset', 2],
  ['IT-06', 'Cable', 6],
].map(([binId, label, recordedStock]) => ({
  binId,
  label,
  item: label.toLowerCase(),
  n16: 0,
  close: false,
  recordedStock,
  priceCents: 0,
}));

const ES = { Dock: 'Base', Charger: 'Cargador', Headset: 'Audífonos' };

const isCloset = (bins) => bins.length > 0 && bins.every((bin) => Boolean(bin.item));
const isItemName = (label) => CLOSET_BINS.some((bin) => bin.label === label);
const itemName = (label, lang) => (lang === 'es' && ES[label]) || label;

module.exports = { CLOSET_BINS, isCloset, isItemName, itemName };

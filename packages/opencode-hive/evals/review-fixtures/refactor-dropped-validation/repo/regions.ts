function catalogCode(raw: string) {
  return raw.trim().toUpperCase();
}

function partnerCode(raw: string) {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new RangeError('invalid region');
  return code;
}

export function readCatalog(item: { region: string }) {
  return catalogCode(item.region);
}

export function readPartner(row: { destination: string }) {
  return partnerCode(row.destination);
}

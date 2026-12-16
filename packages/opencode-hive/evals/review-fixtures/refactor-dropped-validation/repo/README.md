# Shipping regions

`readCatalog` reads prevalidated region codes from the product catalog.
`readPartner` handles partner uploads. The CSV parser supplies strings but does
not validate region codes. After trimming and uppercasing, each code must be
three ASCII letters. The uploader catches `RangeError` to reject malformed
rows before writing to the shipping table.

Run `node check.ts` with Node 24.

# Demo podaci na hotelskom stagingu (9.12.2026)

Upisano skriptom `scripts/staging-demo-seed.mjs` u instalaciju `192.168.1.199:4200`. Izmišljeni gosti. Zatvoren poslovni dan: nijedan.
Uklanjanje: tipovi, jedinice i cenovnici se isključuju (ne brišu); rezervacije se otkazuju; prijavljeni boravci traže odjavu, a folio ostaje u istoriji. Povraćaj avansa (gotovina 8.200,00 RSD) upisan je na prva tri boravka.

## Tipovi jedinica (unit_type)
- a97812e2-84a1-4a75-ba97-87b2e7f9b975 DEMO-FAM Porodični apartman
- bed9fed1-bb76-41ea-8430-897824a204cd DEMO-STD Apartman Standard

## Jedinice (unit)
- e55bc6ba-610e-4333-b1ce-e2088be08281 A-101
- 0ce0d542-3d3b-4df0-a055-e2f84108bf14 A-102
- db44dc16-464d-4c1b-81de-e18b03297dca A-103
- 114e6758-463a-4c73-8973-b91ec18784f9 B-201
- b575d412-cae7-4be4-af92-07bb9c928d64 B-202

## Cenovnici (rate_plan), cene -10 do +60 dana
- d5ad2f4f-f567-48d4-a315-20f7a9ae38c2 DEMO-BB Smeštaj sa doručkom
- 3b0cb837-bd34-45f2-a14f-2d9d54d07a55 DEMO-RO Samo smeštaj

## Rezervacije (reservation)
- af55e838-5583-4aac-8cee-1226599c00ca R-2026-000002 Marko Jovanović
- 5e1fa0f4-6174-4f56-ac69-976cb2c66da8 R-2026-000003 Ana Petrović
- 4a3d87a8-5ea2-4b1c-a8a2-68201f1de8a7 R-2026-000004 Stefan Nikolić
- f349e7cb-3c4e-4ee2-b574-81b55922262f R-2026-000005 Jelena Marković
- 3b72b290-06a9-455e-bc3d-c88a2fad1cf9 R-2026-000006 Nikola Đorđević
- c08fff28-e794-491f-b3bd-80a301a3587d R-2026-000007 Milica Stanković
- a7f9e90d-f3fa-4aed-a1a8-04a0a9c58720 R-2026-000008 Lukas Weber
- 20c01aec-ab0d-4663-8fd1-8db53daf5027 R-2026-000009 Ivana Ilić
- d4f47ffb-65fc-4324-838d-eb06e9e95174 R-2026-000010 Dragan Pavlović
- b12888c5-a643-43c5-bc16-7e65830242a9 R-2026-000011 Sara Kovačević

## Gosti (guest) nosioci rezervacija
- d1713cf8-6710-47f2-813b-52af6ba4673f Ivana Ilić
- c0ef04b5-ba50-4386-8c59-1155dc5723ce Marko Jovanović
- 86c570ed-5fcb-4884-907f-125a1b1caaf4 Sara Kovačević
- 6a57aa9a-8731-42fb-8630-cb4272f8564d Jelena Marković
- aceb772c-0fad-4fb8-8014-a9230da0324d Stefan Nikolić
- e6d30ac0-7685-46dd-836e-664c4d445530 Dragan Pavlović
- fa42338c-c05b-44fd-91d3-eded67c98206 Ana Petrović
- faaaa12d-fd87-4621-85c8-955390725ec8 Milica Stanković
- d1d92e14-9b0c-428d-9d1e-d106aa060afa Lukas Weber
- b3b1a0d4-ad02-4db5-95ba-4acc2a1b5261 Nikola Đorđević

## Folio na boravcima (prijava, zaduženje Mini bar 1.800,00, uplata 10.000,00 kartica, povraćaj 8.200,00 gotovina)
Marko Jovanović, Ana Petrović, Stefan Nikolić.

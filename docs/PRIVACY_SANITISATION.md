# Privacy sanitisation and personal-name detection (Package B)

**Status:** implemented offline in `src/lib/privacy/` and tested on synthetic corpora. It is **not
used by any live AI path yet**: personal-data AI stays disabled until Package B is activated.
Personal-name detection and comprehensive private-data sanitisation are the Package B release
blockers. This document records what exists and how well it performs.

## 1. What it does

- **Where it runs:**
  - In the browser, before anything leaves the device. Every free-text field of a model-bound
    payload is replaced by a sanitised copy: descriptions, written rules, category names and
    definitions, approved history, and income-source names.
  - On the server again, as a second line of defence. `residualFindings` re-runs every detector
    on the sanitised fields, and the gate **refuses** a request with any finding (it never
    "fixes" a payload silently).
- **What it keeps:** amounts, dates, currencies, ids and enumerations are unchanged. They are
  needed and contain no identity.
- **Placeholders:**
  - typed placeholders for identifiers: `[card]`, `[iban]`, `[account]`, `[id]`, `[email]`,
    `[handle]`, `[phone]`, `[secret]`, `[ref]`, `[url]`, `[address]`;
  - **request-scoped pseudonyms** for people: `[person-1]`, `[person-2]`, … The same person keeps
    the same pseudonym within one request, so the model can see "the same counterparty" but never
    who. The mapping stays on the device.
- **Preview report:** for each field, the kinds of data masked and the placeholder used, never
  the original text. It feeds the payload preview shown before consent.

## 2. Detectors

| Kind | Method |
|---|---|
| Payment cards | 13–19 digits with optional separators, **Luhn** check |
| IBAN | shape and **mod-97** check (an invalid checksum is still masked as "likely") |
| Aadhaar | 12 digits, **Verhoeff** check |
| Spanish DNI/NIE | **check letter** |
| Indian PAN, US SSN, UK National Insurance | format rules |
| Masked account suffixes | "ending 4821", "A/C XX4821", "…4821", "****4821" (multilingual labels) |
| Long numbers and references | 5+ digit runs (dates excluded); mixed alphanumeric references |
| E-mail, payment handles (UPI VPAs), URLs | format rules |
| Phone numbers | international "+" form or a TEL/PHONE/MOB label |
| Secrets | the value after OTP, PIN, CVV/CVC, PASSCODE, PASSWORD (several languages) |
| Street addresses | house number plus a street word (EN, DE, ES, FR, IT, NL, IN) |
| **Personal names** | see §3 |

## 3. Multilingual personal-name detection

Five sources, combined:

1. **Names the owner provides.** The owner's own name, household members and contacts are always
   masked, in any case and with any accents. Each part of three or more letters is masked too.
2. **Payment-rail phrases** (98 phrases) in 12+ languages: Zelle, Venmo, Cash App, PayPal, Faster Payments,
   Osko/PayID, PayNow, Interac, Bizum, transferencia, PIX, MB WAY, Überweisung/Gutschrift/Dauerauftrag,
   virement, Lydia, bonifico, Satispay, Tikkie, overboeking, GCash, DuitNow and more. The
   counterparty that follows is masked:
   - it stops at a number, a purpose word ("MIETE", "CENA", "LOYER", "RENT", "DINNER", …), or an
     own-account word ("SAVINGS", "CARD", …);
   - **"when in doubt on a rail, mask"**;
   - a business word right after it ("… LTD", "… GMBH", "… ALLOCATIONS") marks an organisation
     instead.
3. **UPI/IMPS payee fields** (`UPI/<ref>/<payee>/<handle>`): a payee of two to four words without
   business words is a person.
4. **Lexicon patterns**, from 617 given names and 743 surnames across English, Spanish,
   Portuguese, French, Italian, German, Dutch, Nordic, Slavic, Indian, Arabic, Persian, Turkish,
   African, Chinese, Japanese, Korean, Vietnamese and Filipino naming:
   - a given name followed by a name;
   - initial plus surname;
   - surname plus initial;
   - surname plus given name;
   - a given name standing alone.

   Names that are common words (May, Grace, Mark, Bill, King, Price, Baker, …) are deliberately
   excluded. They are still caught on rails and with initials.
5. **Non-Latin scripts after transfer keywords:**

   | Script | Keywords |
   |---|---|
   | Japanese | 振込/フリコミ |
   | Chinese | 转账/转给 |
   | Korean | 이체/송금 |
   | Cyrillic | перевод |
   | Arabic | تحويل/حوالة |
   | Devanagari | भुगतान/को भेजा |

**Guards against false positives:**
- a business word right before the name, or up to two words after it ("BOULANGERIE PAUL",
  "SHREE GANESH MEDICALS", "FICTIVE SOFTWARE PVT LTD");
- a possessive brand ("TRADER JOE'S", "MARIA'S PIZZERIA");
- a per-profile list of business names the owner has confirmed (local).

## 4. Evaluation (synthetic; measured 2026-12-01)

| Corpus | People masked | Identifiers masked | Purpose words kept | Businesses wrongly masked |
|---|---|---|---|---|
| Development (`fixtures/synthetic/privacy/name-corpus.json`, with identifier cases assembled in `tests/privacy.test.ts`; used while building) | **54/54** plus 2/2 owner-provided names | **19/19** | 6/6 | **0/69** |
| **Held-out** (`name-corpus-heldout.json`; written after the detector and **not used for tuning**) | **28/28** (12+ languages and scripts) | — | — | **3/38** |

The development corpus covers English (US, UK, AU, CA, SG), Indian UPI/IMPS, Hindi (Devanagari),
Spanish, Mexican Spanish, Brazilian and European Portuguese, German, French, Italian, Dutch,
Japanese, Chinese, Korean, Russian, Arabic and Turkish. It also includes all 62 synthetic
classification merchants as negatives.

**Held-out false positives (recorded, not tuned away):**
- "TRANSFER TO MY SAVINGS ACCOUNT" → `TRANSFER TO [person-1] SAVINGS ACCOUNT`
- "PAYMENT TO HDFC CREDIT CARD" → `PAYMENT TO [person-1] CREDIT CARD`
- "ZELLE TO CHASE CREDIT CARD" → `ZELLE TO [person-1] CREDIT CARD`

All three are transfers to the user's own account, where an unknown word (a bank name or "MY")
precedes an own-account word. They are privacy-safe (masking errs on the safe side) but cost
classification context. A general fix exists: stop the counterparty when an own-account word
follows within two tokens. It must be validated on a **new** held-out corpus before it counts.

## 5. Known limitations

- **Unrecognisable names outside a rail are not masked.** A name missing from the lexicons, with
  no initial and not after a payment rail, remains visible. An example is a rare given name
  standing alone in a free-text note. Masking every unknown word would destroy merchant names.
  Mitigations:
  - owner-provided names are always masked;
  - rails mask in doubt;
  - the payload preview lets the user see exactly what would be sent before consenting.
- **Famous name-shaped businesses are masked** ("JOHN LEWIS"). This is safe; the per-profile
  business list reduces it.
- **Both corpora are synthetic and written by the developer.** Release acceptance needs:
  - an independent held-out evaluation (owner-provided synthetic descriptions, or a third-party
    corpus);
  - a payload-preview review by the owner on real data, locally only.
- **Address detection is pattern-based** (house number plus street word). Postcodes alone are
  not masked.

## 6. API

```ts
import { sanitizeText, Pseudonyms, sanitizeClassificationPayload, residualFindings, detectSensitive } from "@/lib/privacy";
const out = sanitizeClassificationPayload(input, { knownNames: ["<owner's name>"], businessNames: [] });
// out.payload (send), out.report (preview), out.people, out.residual (must be [] to send)
```

Tests: `tests/privacy.test.ts`.

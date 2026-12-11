// netlify/functions/alabama-contracts.js — CC-native Alabama contract templates (Dec 3, 2026).
//
// Troy's three Alabama disclosure documents, wired to work entirely
// inside the Command Center — NEVER HighLevel (Alabama is a brand-new
// market; Troy has NOTHING for Alabama in HighLevel, Dec 3, ~3:04 PM).
// The Command Center's existing contract send (esign.js) only works
// through HighLevel document templates ("Contract text comes ONLY from
// the HL template"), so Alabama gets its own template home here: the
// text lives in this module, tokens merge from the CC enrollment
// record (cc-enrollments), and the filled document is prepared, held
// for the closing attorney, and sent from the CC — no HL API call,
// no HL template id, no HL custom-field id anywhere in this path.
//
// HARD LOCK (Troy, Dec 3, ~2:59 PM, voice): "I'm not doing that
// review. Those language are hard lock cap." The wording below IS the
// final language. Clean-up is formatting/presentation and merge-field
// mapping ONLY — never reword a disclosure. The regression suite
// (alabama-contracts-regression.js) re-reads the source .md files and
// FAILS if these bodies ever drift from them.
//
// TEMPLATE BODIES — VERBATIM from ~/workspace/alabama-contracts/:
//   purchase   <- alabama-purchase-agreement.md
//   assignment <- alabama-assignment-agreement.md
//   notice     <- alabama-notice-of-assignment.md
// The bodies below were generated from those files on 2026-12-03 (see
// the regen command at the bottom of this header). Do NOT hand-edit
// them: after a .md change, restore the placeholders and re-run:
//   cd ~/workspace/dashboard-src
//   sed -i 's/^  purchase: ".*",$/  purchase: "REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)\n\n1. PARTIES AND PROPERTY\nThis Real Estate Purchase and Sale Agreement (\"Agreement\") is entered into on {{right_now.date}} (\"Effective Date\") by and between:\nSELLER: {{contact.name}} (\"Seller\")\nSeller Address: {{contact.address1}}, {{contact.city}}, {{contact.state}} {{contact.postal_code}}\nSeller Phone / Email: {{contact.phone}} | {{contact.email}}\n\nBUYER: Fitness Lead Machine LLC, and/or assigns (\"Buyer\")\nBuyer Mailing Address: [Insert Buyer Business Address]\nBuyer Email: [Insert Buyer Business Email]\n\nSeller agrees to sell and convey, and Buyer agrees to purchase, all right, title, and interest in and to the real property located at:\nProperty Street Address: {{opportunity.property_address}}\nCity / State / ZIP: {{opportunity.city}}, AL {{opportunity.zip}}\nCounty: {{opportunity.county}} County, Alabama\nParcel ID / Tax Map Number: {{opportunity.parcel_id}}\nLegal Description: As recorded in the Office of the Judge of Probate of {{opportunity.county}} County, Alabama (together with all improvements, fixtures, and appurtenances thereon, the \"Property\").\n\n2. PURCHASE PRICE AND EARNEST MONEY DEPOSIT\n(a) Purchase Price: The total purchase price to be paid by Buyer is ${{opportunity.offer_price}} (\"Purchase Price\"), payable in cash or certified funds at Closing, subject to standard prorations and adjustments.\n(b) Earnest Money Deposit: Within three (3) business days after the expiration of the Due Diligence Period (or within three (3) business days of the Effective Date, if mutually agreed), Buyer shall deposit One Hundred Dollars ($100.00) (\"Earnest Money\") with [Insert Alabama Title Company / Closing Attorney Name] (\"Escrow Agent\"). Earnest Money shall be credited toward the Purchase Price at Closing.\n\n3. CLOSING DATE AND ESCROW AGENT\n(a) Closing Date: Closing shall occur on or before {{opportunity.closing_date}} (or within thirty (30) days after the Effective Date, unless extended in writing by mutual agreement) at the offices of Escrow Agent or via remote mail-away/electronic closing.\n(b) Closing Costs: Buyer shall pay standard closing costs, title search, title insurance policy, and deed recording fees, EXCEPT that Seller shall pay off all existing mortgages, deeds of trust, delinquent property taxes, municipal liens, code enforcement fines, HOA assessments, and title curative costs required to deliver clear and marketable title. Ad valorem property taxes for the current year shall be prorated as of the Closing Date.\n\n4. \"AS-IS, WHERE-IS\" CONDITION & ALABAMA CAVEAT EMPTOR\nSeller sells and Buyer purchases the Property in its present \"AS-IS, WHERE-IS\" physical condition, with all faults, without warranties or representations by Seller as to physical condition or habitability, except as expressly stated herein and except for Seller's duty under Alabama law to disclose known latent defects affecting health or safety and to comply with federal Lead-Based Paint disclosure requirements for residential dwellings built prior to 1978. Seller shall maintain the Property in its current condition through Closing and remove all personal property and debris prior to possession, unless otherwise agreed in writing.\n\n5. DUE DILIGENCE AND INSPECTION PERIOD\nBuyer shall have fifteen (15) calendar days following the Effective Date (\"Due Diligence Period\") to inspect the Property, verify zoning, title, municipal liens, code compliance, and market feasibility. During the Due Diligence Period, Seller shall grant Buyer, its contractors, inspectors, partners, and prospective assignees reasonable access to the Property upon advance notice. Buyer may terminate this Agreement in its sole and absolute discretion for any reason or no reason by delivering written notice to Seller prior to 11:59 PM on the final day of the Due Diligence Period, in which event the Earnest Money (if deposited) shall be refunded immediately to Buyer and neither party shall have any further obligation hereunder.\n\n6. TITLE AND CONVEYANCE\nAt Closing, Seller shall convey good, marketable, and insurable fee simple title to Buyer (or Buyer's assignee) by Statutory Warranty Deed, free and clear of all liens, encumbrances, and claims except standard utility easements and current non-delinquent taxes. If title defects are discovered, Seller shall have fifteen (15) days to cure them; if uncured, Buyer may terminate this Agreement and receive a full refund of Earnest Money.\n\n7. ALABAMA EQUITABLE INTEREST & MARKETING DISCLOSURE (ALA. CODE § 8-42-2)\nBuyer is purchasing the Property as a principal for investment purposes and reserves the absolute right to assign this Agreement and its contractual equitable interest to a third party for a fee or profit without further consent from Seller. Pursuant to Code of Alabama § 8-42-2, Buyer hereby discloses to Seller in writing, prior to commencing any marketing activity, Buyer's intent to market and potentially assign its equitable interest in this Agreement. Seller acknowledges and consents to such marketing and assignment rights, provided that Buyer delivers written notice to Seller of the effective date of any executed assignment at least three (3) business days prior to said effective date.\n\nSeller Initials: ________   Date: ______________\n\n8. FEDERAL FINCEN / CORPORATE TRANSPARENCY COMPLIANCE\nEach party agrees to timely provide all entity, beneficial ownership, identification, and transaction information reasonably requested by Escrow Agent to comply with federal Financial Crimes Enforcement Network (FinCEN) residential real estate reporting regulations and anti-money laundering requirements.\n\n9. DEFAULT AND REMEDIES\nIf Buyer defaults under this Agreement after the expiration of the Due Diligence Period, Seller's sole and exclusive remedy shall be to retain the Earnest Money as full liquidated damages. If Seller defaults or refuses to close, Buyer may either (a) terminate this Agreement and receive an immediate return of Earnest Money, or (b) pursue specific performance and all remedies available at law or equity.\n\n10. OFFER EXPIRATION (24-HOUR EXPLODING OFFER)\nThis offer is valid until 11:59 PM on the calendar day following delivery to Seller (twenty-four [24] hours from presentation). If not executed and returned by Seller prior to expiration, this offer shall automatically become null and void.\n\n11. GOVERNING LAW & ENTIRE AGREEMENT\nThis Agreement shall be governed by and construed in accordance with the laws of the State of Alabama. This document constitutes the entire agreement between the parties and may only be amended in writing signed by both parties. Electronic signatures shall be deemed originals for all purposes.\n\nIN WITNESS WHEREOF, the parties have executed this Agreement as of the dates set forth below.\n\nBUYER: Fitness Lead Machine LLC\nBy: ____________________________________\nName: Troy Thomas, Authorized Representative\nDate: {{right_now.date}}\n\nSELLER:\nSignature: ____________________________________\nPrinted Name: {{contact.name}}\nDate: ____________________________________\n",/' netlify/functions/alabama-contracts.js
//   sed -i 's/^  assignment: ".*",$/  assignment: "ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT\n\n1. DISCLOSURE OF EQUITABLE INTEREST (ALA. CODE § 8-42-2)\nPursuant to Code of Alabama § 8-42-2, Assignor (Fitness Lead Machine LLC) hereby discloses in writing to Assignee that Assignor currently holds an equitable interest in the Property described below solely as the contract purchaser under an executory Real Estate Purchase and Sale Agreement with the Seller of record, and does NOT hold legal title or the deed to the Property. Assignor is assigning its contractual rights and equitable interest under said Purchase Agreement for an assignment fee and is not acting as a licensed real estate broker or agent for either party.\n\nAssignee Initials: ________   Date: ______________\n\n2. PARTIES AND UNDERLYING CONTRACT\nThis Assignment of Real Estate Purchase and Sale Agreement (\"Assignment\") is entered into on [Insert Assignment Date] by and between:\nASSIGNOR: Fitness Lead Machine LLC (\"Assignor\")\nASSIGNEE: [Insert End Buyer Legal Name / LLC] (\"Assignee\")\nAssignee Address: [Insert End Buyer Address]\nAssignee Phone / Email: [Insert End Buyer Phone] | [Insert End Buyer Email]\n\nAssignor is the Buyer under that certain Real Estate Purchase and Sale Agreement dated [Insert A-to-B Contract Date] (\"Purchase Agreement\") with [Insert Seller Full Name] (\"Seller\") for the purchase of the real property located at:\nProperty Address: [Insert Street Address, Birmingham, AL ZIP]\nCounty / Parcel ID: [Insert County] County, AL | Parcel ID: [Insert Parcel ID]\n\n3. ASSIGNMENT AND CONSIDERATION\nFor good and valuable consideration, Assignor hereby assigns, transfers, and conveys to Assignee all of Assignor's right, title, interest, and obligations as Buyer under the Purchase Agreement. Assignee hereby accepts this Assignment and agrees to assume and perform all obligations of Buyer under the Purchase Agreement, including closing on or before [Insert Closing Date].\n\n4. ASSIGNMENT FEE, EARNEST MONEY, AND TRANSACTION FEE\n(a) Total Assignment Fee: Assignee agrees to pay Assignor an Assignment Fee of $[Insert Assignment Fee] at Closing.\n(b) Non-Refundable Earnest Money Deposit: Within twenty-four (24) hours of executing this Assignment, Assignee shall wire a non-refundable Earnest Money Deposit of Two Thousand Dollars ($2,000.00) (\"Assignee EMD\") directly to [Insert Alabama Title Company / Closing Attorney Name] (\"Escrow Agent\"), which shall be credited toward the total acquisition price at Closing.\n(c) Administrative Transaction Fee: Assignee shall pay an administrative transaction coordination fee of Seven Hundred Forty-Nine Dollars ($749.00) to Fitness Lead Machine LLC at Closing.\n(d) Closing Costs: Assignee shall pay all Buyer closing costs, title insurance, recording fees, and escrow fees required under the Purchase Agreement.\n\n5. \"AS-IS\" ACKNOWLEDGMENT & NO RELIANCE\nAssignee acknowledges that it has conducted its own independent due diligence regarding the Property's physical condition, square footage, repair estimates, zoning, title, and after-repair value (ARV). Assignee is acquiring the Purchase Agreement and the Property strictly \"AS-IS, WHERE-IS\" and waives any inspection contingencies under the Purchase Agreement upon execution of this Assignment.\n\n6. DEFAULT AND NON-CIRCUMVENTION\n(a) Assignee Default: Time is of the essence. If Assignee fails to timely deposit the $2,000.00 Assignee EMD or fails to close in accordance with the Purchase Agreement, Assignee shall forfeit the $2,000.00 Assignee EMD to Assignor as liquidated damages, and all rights under the Purchase Agreement shall immediately revert to Assignor without further notice.\n(b) Non-Circumvention: Assignee agrees not to contact the Seller directly or circumvent Assignor in any transaction involving the Property for a period of twelve (12) months from the date hereof.\n\n7. GOVERNING LAW\nThis Assignment shall be governed by the laws of the State of Alabama. Electronic signatures shall be binding as originals.\n\nASSIGNOR: Fitness Lead Machine LLC\nBy: ____________________________________\nName: Troy Thomas, Authorized Representative\nDate: ____________________________________\n\nASSIGNEE: [Insert End Buyer Name / LLC]\nBy: ____________________________________\nPrinted Name & Title: ____________________________________\nDate: ____________________________________\n",/' netlify/functions/alabama-contracts.js
//   sed -i 's/^  notice: ".*",$/  notice: "NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST\n(PURSUANT TO CODE OF ALABAMA § 8-42-2)\n\nDate of Notice: [Insert Date Sent]\nDelivery Method: [Email / DocuSign / Certified Mail / Hand Delivery]\n\nTO (SELLER):\n[Insert Seller Full Name]\n[Insert Seller Mailing Address]\n[Insert Seller Email / Phone]\n\nFROM (BUYER / ASSIGNOR):\nFitness Lead Machine LLC\n[Insert Buyer Mailing Address]\n\nRE: Real Estate Purchase and Sale Agreement dated [Insert A-to-B Contract Date] (\"Agreement\")\nProperty Address: [Insert Street Address, Birmingham, AL ZIP]\n\nDear [Insert Seller Name],\n\nPursuant to Code of Alabama § 8-42-2, please accept this formal written notice that Buyer/Assignor, Fitness Lead Machine LLC, has entered into an agreement to assign its contractual equitable interest under the above-referenced Real Estate Purchase and Sale Agreement to:\n\nASSIGNEE (END BUYER): [Insert End Buyer Legal Name / LLC]\n\nEFFECTIVE DATE OF ASSIGNMENT: [Insert Effective Date — MUST be at least three (3) business days after the Date of Notice above]\n\nPlease be advised that all purchase price terms, your net proceeds at closing, and all closing obligations under our original Purchase and Sale Agreement remain completely unchanged. Our closing agent, [Insert Alabama Title Company / Closing Attorney Name], will continue coordinating with you toward our scheduled closing date of [Insert Closing Date].\n\nIf you have any questions, please contact us directly.\n\nSincerely,\n\n____________________________________\nTroy Thomas, Authorized Representative\nFitness Lead Machine LLC\n[Insert Phone Number] | [Insert Email Address]\n\nACKNOWLEDGMENT OF RECEIPT BY SELLER (Optional):\nReceived on: ______________________\nSeller Signature: ____________________________________\n",/' netlify/functions/alabama-contracts.js
//   node -e "const fs=require('fs');let s=fs.readFileSync('netlify/functions/alabama-contracts.js','utf8');for(const [k,f] of [['purchase','alabama-purchase-agreement.md'],['assignment','alabama-assignment-agreement.md'],['notice','alabama-notice-of-assignment.md']]){const b=fs.readFileSync('/home/hatch/workspace/alabama-contracts/'+f,'utf8');const re=new RegExp('__AL_BODY_'+k.toUpperCase()+'__','g');if(!re.test(s))throw new Error('placeholder missing: '+k);s=s.replace(re,JSON.stringify(b));}fs.writeFileSync('netlify/functions/alabama-contracts.js',s);console.log('Alabama bodies regenerated verbatim.');"
//
// NOTE — Dec 3, ~3:45 PM (Troy, voice): "we're doing both parcel ID
// and the legal description." The purchase agreement as Troy pasted
// it carries NO slot for the full legal-description text: its Legal
// Description line points at the recording office ("As recorded in
// the Office of the Judge of Probate...") and the parcel renders as
// Parcel ID / Tax Map Number. The merge therefore ADDS one line
// directly under that Legal Description line — "Legal Description
// (full text): <legal>" — presentation only. The pasted line itself
// is never altered and TEMPLATE_BODIES.purchase stays byte-verbatim
// against alabama-purchase-agreement.md (the regression suite
// enforces it). The legal-description hard lock now verifies on
// BOTH the rendered parcel ID and the rendered full legal text
// (renderedVia 'apn-plus-legal'); either one missing fails the
// gate and the document never sends.
//
// This module is PURE (no Blobs, no network, no sends, no money):
// every function is input-in, result-out, so the fixture suite tests
// it with no live calls.
'use strict';

const contractFields = require('./contract-fields');

const TEMPLATE_BODIES = {
  purchase: "REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)\n\n1. PARTIES AND PROPERTY\nThis Real Estate Purchase and Sale Agreement (\"Agreement\") is entered into on {{right_now.date}} (\"Effective Date\") by and between:\nSELLER: {{contact.name}} (\"Seller\")\nSeller Address: {{contact.address1}}, {{contact.city}}, {{contact.state}} {{contact.postal_code}}\nSeller Phone / Email: {{contact.phone}} | {{contact.email}}\n\nBUYER: Fitness Lead Machine LLC, and/or assigns (\"Buyer\")\nBuyer Mailing Address: [Insert Buyer Business Address]\nBuyer Email: [Insert Buyer Business Email]\n\nSeller agrees to sell and convey, and Buyer agrees to purchase, all right, title, and interest in and to the real property located at:\nProperty Street Address: {{opportunity.property_address}}\nCity / State / ZIP: {{opportunity.city}}, AL {{opportunity.zip}}\nCounty: {{opportunity.county}} County, Alabama\nParcel ID / Tax Map Number: {{opportunity.parcel_id}}\nLegal Description: As recorded in the Office of the Judge of Probate of {{opportunity.county}} County, Alabama (together with all improvements, fixtures, and appurtenances thereon, the \"Property\").\n\n2. PURCHASE PRICE AND EARNEST MONEY DEPOSIT\n(a) Purchase Price: The total purchase price to be paid by Buyer is ${{opportunity.offer_price}} (\"Purchase Price\"), payable in cash or certified funds at Closing, subject to standard prorations and adjustments.\n(b) Earnest Money Deposit: Within three (3) business days after the expiration of the Due Diligence Period (or within three (3) business days of the Effective Date, if mutually agreed), Buyer shall deposit One Hundred Dollars ($100.00) (\"Earnest Money\") with [Insert Alabama Title Company / Closing Attorney Name] (\"Escrow Agent\"). Earnest Money shall be credited toward the Purchase Price at Closing.\n\n3. CLOSING DATE AND ESCROW AGENT\n(a) Closing Date: Closing shall occur on or before {{opportunity.closing_date}} (or within thirty (30) days after the Effective Date, unless extended in writing by mutual agreement) at the offices of Escrow Agent or via remote mail-away/electronic closing.\n(b) Closing Costs: Buyer shall pay standard closing costs, title search, title insurance policy, and deed recording fees, EXCEPT that Seller shall pay off all existing mortgages, deeds of trust, delinquent property taxes, municipal liens, code enforcement fines, HOA assessments, and title curative costs required to deliver clear and marketable title. Ad valorem property taxes for the current year shall be prorated as of the Closing Date.\n\n4. \"AS-IS, WHERE-IS\" CONDITION & ALABAMA CAVEAT EMPTOR\nSeller sells and Buyer purchases the Property in its present \"AS-IS, WHERE-IS\" physical condition, with all faults, without warranties or representations by Seller as to physical condition or habitability, except as expressly stated herein and except for Seller's duty under Alabama law to disclose known latent defects affecting health or safety and to comply with federal Lead-Based Paint disclosure requirements for residential dwellings built prior to 1978. Seller shall maintain the Property in its current condition through Closing and remove all personal property and debris prior to possession, unless otherwise agreed in writing.\n\n5. DUE DILIGENCE AND INSPECTION PERIOD\nBuyer shall have fifteen (15) calendar days following the Effective Date (\"Due Diligence Period\") to inspect the Property, verify zoning, title, municipal liens, code compliance, and market feasibility. During the Due Diligence Period, Seller shall grant Buyer, its contractors, inspectors, partners, and prospective assignees reasonable access to the Property upon advance notice. Buyer may terminate this Agreement in its sole and absolute discretion for any reason or no reason by delivering written notice to Seller prior to 11:59 PM on the final day of the Due Diligence Period, in which event the Earnest Money (if deposited) shall be refunded immediately to Buyer and neither party shall have any further obligation hereunder.\n\n6. TITLE AND CONVEYANCE\nAt Closing, Seller shall convey good, marketable, and insurable fee simple title to Buyer (or Buyer's assignee) by Statutory Warranty Deed, free and clear of all liens, encumbrances, and claims except standard utility easements and current non-delinquent taxes. If title defects are discovered, Seller shall have fifteen (15) days to cure them; if uncured, Buyer may terminate this Agreement and receive a full refund of Earnest Money.\n\n7. ALABAMA EQUITABLE INTEREST & MARKETING DISCLOSURE (ALA. CODE § 8-42-2)\nBuyer is purchasing the Property as a principal for investment purposes and reserves the absolute right to assign this Agreement and its contractual equitable interest to a third party for a fee or profit without further consent from Seller. Pursuant to Code of Alabama § 8-42-2, Buyer hereby discloses to Seller in writing, prior to commencing any marketing activity, Buyer's intent to market and potentially assign its equitable interest in this Agreement. Seller acknowledges and consents to such marketing and assignment rights, provided that Buyer delivers written notice to Seller of the effective date of any executed assignment at least three (3) business days prior to said effective date.\n\nSeller Initials: ________   Date: ______________\n\n8. FEDERAL FINCEN / CORPORATE TRANSPARENCY COMPLIANCE\nEach party agrees to timely provide all entity, beneficial ownership, identification, and transaction information reasonably requested by Escrow Agent to comply with federal Financial Crimes Enforcement Network (FinCEN) residential real estate reporting regulations and anti-money laundering requirements.\n\n9. DEFAULT AND REMEDIES\nIf Buyer defaults under this Agreement after the expiration of the Due Diligence Period, Seller's sole and exclusive remedy shall be to retain the Earnest Money as full liquidated damages. If Seller defaults or refuses to close, Buyer may either (a) terminate this Agreement and receive an immediate return of Earnest Money, or (b) pursue specific performance and all remedies available at law or equity.\n\n10. OFFER EXPIRATION (24-HOUR EXPLODING OFFER)\nThis offer is valid until 11:59 PM on the calendar day following delivery to Seller (twenty-four [24] hours from presentation). If not executed and returned by Seller prior to expiration, this offer shall automatically become null and void.\n\n11. GOVERNING LAW & ENTIRE AGREEMENT\nThis Agreement shall be governed by and construed in accordance with the laws of the State of Alabama. This document constitutes the entire agreement between the parties and may only be amended in writing signed by both parties. Electronic signatures shall be deemed originals for all purposes.\n\nIN WITNESS WHEREOF, the parties have executed this Agreement as of the dates set forth below.\n\nBUYER: Fitness Lead Machine LLC\nBy: ____________________________________\nName: Troy Thomas, Authorized Representative\nDate: {{right_now.date}}\n\nSELLER:\nSignature: ____________________________________\nPrinted Name: {{contact.name}}\nDate: ____________________________________\n",
  assignment: "ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT\n\n1. DISCLOSURE OF EQUITABLE INTEREST (ALA. CODE § 8-42-2)\nPursuant to Code of Alabama § 8-42-2, Assignor (Fitness Lead Machine LLC) hereby discloses in writing to Assignee that Assignor currently holds an equitable interest in the Property described below solely as the contract purchaser under an executory Real Estate Purchase and Sale Agreement with the Seller of record, and does NOT hold legal title or the deed to the Property. Assignor is assigning its contractual rights and equitable interest under said Purchase Agreement for an assignment fee and is not acting as a licensed real estate broker or agent for either party.\n\nAssignee Initials: ________   Date: ______________\n\n2. PARTIES AND UNDERLYING CONTRACT\nThis Assignment of Real Estate Purchase and Sale Agreement (\"Assignment\") is entered into on [Insert Assignment Date] by and between:\nASSIGNOR: Fitness Lead Machine LLC (\"Assignor\")\nASSIGNEE: [Insert End Buyer Legal Name / LLC] (\"Assignee\")\nAssignee Address: [Insert End Buyer Address]\nAssignee Phone / Email: [Insert End Buyer Phone] | [Insert End Buyer Email]\n\nAssignor is the Buyer under that certain Real Estate Purchase and Sale Agreement dated [Insert A-to-B Contract Date] (\"Purchase Agreement\") with [Insert Seller Full Name] (\"Seller\") for the purchase of the real property located at:\nProperty Address: [Insert Street Address, Birmingham, AL ZIP]\nCounty / Parcel ID: [Insert County] County, AL | Parcel ID: [Insert Parcel ID]\n\n3. ASSIGNMENT AND CONSIDERATION\nFor good and valuable consideration, Assignor hereby assigns, transfers, and conveys to Assignee all of Assignor's right, title, interest, and obligations as Buyer under the Purchase Agreement. Assignee hereby accepts this Assignment and agrees to assume and perform all obligations of Buyer under the Purchase Agreement, including closing on or before [Insert Closing Date].\n\n4. ASSIGNMENT FEE, EARNEST MONEY, AND TRANSACTION FEE\n(a) Total Assignment Fee: Assignee agrees to pay Assignor an Assignment Fee of $[Insert Assignment Fee] at Closing.\n(b) Non-Refundable Earnest Money Deposit: Within twenty-four (24) hours of executing this Assignment, Assignee shall wire a non-refundable Earnest Money Deposit of Two Thousand Dollars ($2,000.00) (\"Assignee EMD\") directly to [Insert Alabama Title Company / Closing Attorney Name] (\"Escrow Agent\"), which shall be credited toward the total acquisition price at Closing.\n(c) Administrative Transaction Fee: Assignee shall pay an administrative transaction coordination fee of Seven Hundred Forty-Nine Dollars ($749.00) to Fitness Lead Machine LLC at Closing.\n(d) Closing Costs: Assignee shall pay all Buyer closing costs, title insurance, recording fees, and escrow fees required under the Purchase Agreement.\n\n5. \"AS-IS\" ACKNOWLEDGMENT & NO RELIANCE\nAssignee acknowledges that it has conducted its own independent due diligence regarding the Property's physical condition, square footage, repair estimates, zoning, title, and after-repair value (ARV). Assignee is acquiring the Purchase Agreement and the Property strictly \"AS-IS, WHERE-IS\" and waives any inspection contingencies under the Purchase Agreement upon execution of this Assignment.\n\n6. DEFAULT AND NON-CIRCUMVENTION\n(a) Assignee Default: Time is of the essence. If Assignee fails to timely deposit the $2,000.00 Assignee EMD or fails to close in accordance with the Purchase Agreement, Assignee shall forfeit the $2,000.00 Assignee EMD to Assignor as liquidated damages, and all rights under the Purchase Agreement shall immediately revert to Assignor without further notice.\n(b) Non-Circumvention: Assignee agrees not to contact the Seller directly or circumvent Assignor in any transaction involving the Property for a period of twelve (12) months from the date hereof.\n\n7. GOVERNING LAW\nThis Assignment shall be governed by the laws of the State of Alabama. Electronic signatures shall be binding as originals.\n\nASSIGNOR: Fitness Lead Machine LLC\nBy: ____________________________________\nName: Troy Thomas, Authorized Representative\nDate: ____________________________________\n\nASSIGNEE: [Insert End Buyer Name / LLC]\nBy: ____________________________________\nPrinted Name & Title: ____________________________________\nDate: ____________________________________\n",
  notice: "NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST\n(PURSUANT TO CODE OF ALABAMA § 8-42-2)\n\nDate of Notice: [Insert Date Sent]\nDelivery Method: [Email / DocuSign / Certified Mail / Hand Delivery]\n\nTO (SELLER):\n[Insert Seller Full Name]\n[Insert Seller Mailing Address]\n[Insert Seller Email / Phone]\n\nFROM (BUYER / ASSIGNOR):\nFitness Lead Machine LLC\n[Insert Buyer Mailing Address]\n\nRE: Real Estate Purchase and Sale Agreement dated [Insert A-to-B Contract Date] (\"Agreement\")\nProperty Address: [Insert Street Address, Birmingham, AL ZIP]\n\nDear [Insert Seller Name],\n\nPursuant to Code of Alabama § 8-42-2, please accept this formal written notice that Buyer/Assignor, Fitness Lead Machine LLC, has entered into an agreement to assign its contractual equitable interest under the above-referenced Real Estate Purchase and Sale Agreement to:\n\nASSIGNEE (END BUYER): [Insert End Buyer Legal Name / LLC]\n\nEFFECTIVE DATE OF ASSIGNMENT: [Insert Effective Date — MUST be at least three (3) business days after the Date of Notice above]\n\nPlease be advised that all purchase price terms, your net proceeds at closing, and all closing obligations under our original Purchase and Sale Agreement remain completely unchanged. Our closing agent, [Insert Alabama Title Company / Closing Attorney Name], will continue coordinating with you toward our scheduled closing date of [Insert Closing Date].\n\nIf you have any questions, please contact us directly.\n\nSincerely,\n\n____________________________________\nTroy Thomas, Authorized Representative\nFitness Lead Machine LLC\n[Insert Phone Number] | [Insert Email Address]\n\nACKNOWLEDGMENT OF RECEIPT BY SELLER (Optional):\nReceived on: ______________________\nSeller Signature: ____________________________________\n",
};

// ---- template metadata ----
// `gates` names the send gates that apply: 'legal' (the Nov 17 legal-
// description hard lock, purchase only) and 'three-day' (Ala. Code
// § 8-42-2: assignment effective date >= 3 business days after the
// notice date, notice only). Every document ALSO passes the attorney
// hold: a locked Alabama deal goes to the Alabama closing attorney
// for final sign-off before anything goes out (Troy, Dec 3).
const TEMPLATES = [
  {
    key: 'purchase',
    name: 'AL Purchase Agreement',
    displayName: 'AGREEMENT TO PURCHASE REAL ESTATE ALABAMA',
    docTitle: 'REAL ESTATE PURCHASE AND SALE AGREEMENT (STATE OF ALABAMA)',
    description: 'Purchase agreement with the §7 Alabama Equitable Interest & Marketing Disclosure (Ala. Code § 8-42-2) — intent to market/assign disclosed to the seller before any marketing, assignment notice at least 3 business days ahead.',
    gates: ['legal'],
  },
  {
    key: 'assignment',
    name: 'AL Assignment Agreement',
    displayName: 'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT ALABAMA',
    docTitle: 'ASSIGNMENT OF REAL ESTATE PURCHASE AND SALE AGREEMENT',
    description: 'Assignment to the end buyer with the §1 Disclosure of Equitable Interest (assignor holds contract rights only, NOT legal title or the deed). $2,000 assignee EMD, $749 admin fee.',
    gates: [],
  },
  {
    key: 'notice',
    name: 'AL Notice of Assignment',
    displayName: 'NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST ALABAMA',
    docTitle: 'NOTICE OF ASSIGNMENT OF EQUITABLE INTEREST (PURSUANT TO CODE OF ALABAMA § 8-42-2)',
    description: 'Written notice to the seller that the equitable interest was assigned, with an effective date at least 3 business days after the date of notice.',
    gates: ['three-day'],
  },
];

function templateForKey(key) {
  return TEMPLATES.find((t) => t.key === String(key || '')) || null;
}

// ---- fill-in definitions ----
// `pattern` is the EXACT literal span in the document body — merge
// replaces it verbatim. `key` is the form/envelope key (shared across
// spans: the assignee name appears twice in the assignment, one input
// fills both). `recordField` is the enrollment-record field that
// pre-fills the input ('' = typed fresh every time).
const FILLIN_PATTERNS = {
  // Seller-facing: NO escrow-agent fill-in (Troy Dec 8, 2026) —
  // the seller never sees the title company name; generic
  // buyer's-choice wording is applied at presentation below.
  purchase: [],
  assignment: [
    { key: 'assignmentDate', pattern: '[Insert Assignment Date]', label: 'Assignment date', kind: 'date', required: true, recordField: 'assignmentDate' },
    { key: 'assigneeName', pattern: '[Insert End Buyer Legal Name / LLC]', label: 'End buyer legal name / LLC', kind: 'text', max: 200, required: true, recordField: 'assigneeName' },
    { key: 'assigneeAddress', pattern: '[Insert End Buyer Address]', label: 'End buyer address', kind: 'text', max: 300, required: true, recordField: 'assigneeAddress' },
    { key: 'assigneePhone', pattern: '[Insert End Buyer Phone]', label: 'End buyer phone', kind: 'text', max: 32, required: true, recordField: 'assigneePhone' },
    { key: 'assigneeEmail', pattern: '[Insert End Buyer Email]', label: 'End buyer email', kind: 'email', max: 200, required: true, recordField: 'assigneeEmail' },
    { key: 'abContractDate', pattern: '[Insert A-to-B Contract Date]', label: 'A-to-B contract date', kind: 'date', required: true, recordField: 'contractDate' },
    { key: 'sellerName', pattern: '[Insert Seller Full Name]', label: 'Seller full name', kind: 'text', max: 200, required: true, recordField: 'name' },
    { key: 'propertyAddress', pattern: '[Insert Street Address, Birmingham, AL ZIP]', label: 'Property address', kind: 'text', max: 300, required: true, recordField: 'address1' },
    { key: 'county', pattern: '[Insert County]', label: 'County', kind: 'text', max: 100, required: true, recordField: 'county' },
    { key: 'parcelId', pattern: '[Insert Parcel ID]', label: 'Parcel ID', kind: 'text', max: 64, required: true, recordField: 'apn' },
    { key: 'assignmentFee', pattern: '[Insert Assignment Fee]', label: 'Assignment fee ($)', kind: 'money', max: 32, required: true, recordField: 'assignmentFee' },
    { key: 'escrowAgent', pattern: '[Insert Alabama Title Company / Closing Attorney Name]', label: 'Alabama title company / closing attorney (escrow agent)', kind: 'text', max: 200, required: true, recordField: 'escrowAgent' },
    { key: 'assigneeName', pattern: '[Insert End Buyer Name / LLC]', label: 'End buyer legal name / LLC', kind: 'text', max: 200, required: true, recordField: 'assigneeName' },
  ],
  notice: [
    { key: 'noticeDate', pattern: '[Insert Date Sent]', label: 'Date of notice', kind: 'date', required: true, recordField: 'noticeDate' },
    { key: 'deliveryMethod', pattern: '[Email / DocuSign / Certified Mail / Hand Delivery]', label: 'Delivery method', kind: 'select', options: ['Email', 'DocuSign', 'Certified Mail', 'Hand Delivery'], required: true, recordField: 'deliveryMethod' },
    { key: 'sellerName', pattern: '[Insert Seller Full Name]', label: 'Seller full name', kind: 'text', max: 200, required: true, recordField: 'name' },
    { key: 'sellerAddress', pattern: '[Insert Seller Mailing Address]', label: 'Seller mailing address', kind: 'text', max: 300, required: true, recordField: 'sellerAddress' },
    { key: 'sellerContact', pattern: '[Insert Seller Email / Phone]', label: 'Seller email / phone', kind: 'text', max: 200, required: true, recordField: 'sellerContact' },
    { key: 'abContractDate', pattern: '[Insert A-to-B Contract Date]', label: 'A-to-B contract date', kind: 'date', required: true, recordField: 'contractDate' },
    { key: 'propertyAddress', pattern: '[Insert Street Address, Birmingham, AL ZIP]', label: 'Property address', kind: 'text', max: 300, required: true, recordField: 'address1' },
    { key: 'sellerName', pattern: '[Insert Seller Name]', label: 'Seller full name', kind: 'text', max: 200, required: true, recordField: 'name' },
    { key: 'assigneeName', pattern: '[Insert End Buyer Legal Name / LLC]', label: 'End buyer legal name / LLC', kind: 'text', max: 200, required: true, recordField: 'assigneeName' },
    { key: 'effectiveDate', pattern: '[Insert Effective Date — MUST be at least three (3) business days after the Date of Notice above]', label: 'Effective date of assignment', kind: 'date', required: true, recordField: 'assignmentEffectiveDate' },
    // No buyer-phone fill-in (Troy, Dec 11, 2026 12:03 AM ET: "Take my
    // name off and the number Paula Thomas goes their") — the notice
    // signature is Paula Thomas, Fitness Lead Machine LLC, no number.
  ],
};

// Unique form fields per template (dedupe by key — one input fills
// every span that shares it).
function fillinFields(templateKey) {
  const seen = {};
  const out = [];
  for (const p of (FILLIN_PATTERNS[templateKey] || [])) {
    if (!seen[p.key]) { seen[p.key] = true; out.push(p); }
  }
  return out;
}

const AL_ENVELOPE_STATES = ['prepared', 'sent', 'fields-blocked'];

// ---- state detection ----
// Alabama is detected from the lead's PROPERTY state, not the market:
// there is no Alabama market in the Command Center yet (brand-new
// market, first leads still to come). 'AL' or the full 'Alabama'.
function isAlabamaState(state) {
  const s = String(state == null ? '' : state).trim().toUpperCase();
  return s === 'AL' || s === 'ALABAMA';
}
// Panel routing decision: Alabama deals open the CC-native Alabama
// sheet; every other state keeps the existing HighLevel sheet.
function contractRouteForState(state) {
  return isAlabamaState(state) ? 'alabama' : 'highlevel';
}

// ---- small pure helpers ----
function cleanStr(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max && s.length > max ? s.slice(0, max) : s;
}
function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim())) return false;
  return !Number.isNaN(new Date(String(s).trim() + 'T12:00:00Z').getTime());
}
function addDays(dateStr, days) {
  const d = new Date(String(dateStr) + 'T12:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
// Closing date = contract date + 30 days (same standing rule as
// esign.js closingDatePlus30 — re-implemented here so this module
// never requires the HighLevel send path).
function closingDatePlus30(contractDate) {
  if (!contractDate) return { error: 'Contract date is required to compute the closing date (contract date + 30 days).' };
  const out = addDays(contractDate, 30);
  if (!out) return { error: 'Contract date is not a valid date (use YYYY-MM-DD).' };
  return { date: out };
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const STORED_DISPLAY_DATE_RE = /^[A-Za-z]+ \d{1,2}, \d{4}$/;
// How a merged date reads on the document: "December 3, 2026". A
// stored display date ("January 15, 2027") passes through verbatim;
// anything else passes through raw, never guessed.
function formatDateForDoc(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (STORED_DISPLAY_DATE_RE.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(s + 'T12:00:00Z');
    if (!Number.isNaN(d.getTime())) return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
  }
  return s;
}

// ---- the 3-business-day rule (Ala. Code § 8-42-2) ----
// Business days are Mon–Fri (no holiday calendar — a holiday that
// lands on a weekday still counts; the notice itself says "at least
// three (3) business days", and the sheet shows the count so Troy
// can spot a holiday). Counts the business days strictly AFTER the
// notice date through the effective date, inclusive.
function businessDaysBetween(noticeDate, effectiveDate) {
  if (!isValidDateStr(noticeDate) || !isValidDateStr(effectiveDate)) return null;
  const start = new Date(String(noticeDate).trim() + 'T12:00:00Z');
  const end = new Date(String(effectiveDate).trim() + 'T12:00:00Z');
  if (end.getTime() <= start.getTime()) return 0;
  let count = 0;
  const cur = new Date(start.getTime());
  while (cur.getTime() < end.getTime()) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}
// Fail closed: a missing/invalid date, an effective date on or before
// the notice date, or fewer than 3 business days all block.
function checkNoticeDates(noticeDate, effectiveDate) {
  const n = String(noticeDate == null ? '' : noticeDate).trim();
  const e = String(effectiveDate == null ? '' : effectiveDate).trim();
  if (!n || !e) return { ok: false, businessDays: null, error: 'The notice date and the effective date are both required (Ala. Code § 8-42-2: the effective date must be at least 3 business days after the notice date).' };
  if (!isValidDateStr(n) || !isValidDateStr(e)) return { ok: false, businessDays: null, error: 'The notice date or the effective date is not a valid date (use YYYY-MM-DD).' };
  const days = businessDaysBetween(n, e);
  if (days === null || days < 3) {
    return { ok: false, businessDays: days, error: 'The assignment effective date must be at least 3 business days after the notice date (Ala. Code § 8-42-2) — this pair is only ' + (days == null ? '?' : days) + ' business day(s) apart.' };
  }
  return { ok: true, businessDays: days, error: '' };
}

// ---- buyer defaults + presentation (Dec 8, 2026) ----
// Known buyer values fill themselves. The escrow agent is named
// ONLY on the end-buyer-facing assignment (buyer wires the $2,000
// EMD to them); seller-facing purchase + notice never name the
// title company (Troy Dec 8, 2026, ~4:28 PM voice: seller learns
// who it is when the title company contacts them first, exactly
// like Brenda's Florida contract).
// NO buyerAddress / buyerEmail defaults — Troy (Dec 8, 2026,
// voice): "you can't put my address on none of the contracts" and
// "take my email off from the contract. It doesn't need to be
// there." Brenda's Florida contract is the model: buyer block is
// just Fitness Lead Machine LLC and/or assigns — no home address,
// no email. Both lines are removed at presentation below. (His
// email remains an internal copy/notification recipient elsewhere;
// it is never printed in the document.)
// No buyer phone either (Troy, Dec 11, 2026 12:03 AM ET: "Take my
// name off and the number Paula Thomas goes their") — Paula Thomas
// is the LLC signer on every contract and no phone number prints in
// a contract signature block. The (860) Google Voice number stays
// where it belongs (LOI / website), never in a contract.
const BUYER_DEFAULTS = {};
const ESCROW_UNCONFIRMED = '[ESCROW AGENT — Alabama title company / closing attorney: not confirmed yet]';
// Presentation only — TEMPLATE_BODIES stay byte-verbatim against
// Troy's locked .md files; disclosure wording is never touched.
// Troy's standing contract rules applied at render: centered
// PURCHASE CONTRACT / AGREEMENT headings (contracts.html centers
// them, NO logo — Troy Dec 10, 2026: clean paper for the
// title company), NO specific closing date (on or before thirty
// (30) days after the Effective Date), separate Seller 1 / Seller 2
// / Buyer signature blocks, signature dates blank.
function presentationTransform(templateKey, text) {
  let out = String(text || '');
  // Troy Dec 8, 2026: no home address and no email on any
  // contract — the buyer mailing address and buyer email lines
  // come off entirely (no blank label, no placeholder; the notice
  // signature carries no phone either), and any line carrying
  // the home address or his email is stripped defensively. Locked bodies stay byte-verbatim; this
  // is presentation/render only. Disclosure wording untouched.
  out = out.replace('Buyer Mailing Address: [Insert Buyer Business Address]\n', '');
  out = out.replace('Fitness Lead Machine LLC\n[Insert Buyer Mailing Address]\n', 'Fitness Lead Machine LLC\n');
  out = out.replace('Buyer Email: [Insert Buyer Business Email]\n', '');
  out = out.replace('[Insert Phone Number] | [Insert Email Address]\n', '');
  out = out.replace('[Insert Phone Number]\n', '');
  // Paula signs, no Troy name/number (Troy, Dec 11, 2026 12:03 AM ET,
  // chat + screenshot of the notice block: "Take my name off and the
  // number Paula Thomas goes their"). Exact signer phrase only —
  // purchase Buyer line, assignment Assignor line, notice Sincerely
  // block — plus any line that is only the old 860 number. Locked
  // bodies stay byte-verbatim; disclosure wording untouched; the
  // acknowledgment-of-receipt block stays intact.
  out = out.split('Troy Thomas, Authorized Representative').join('Paula Thomas, Authorized Representative');
  out = out.replace(/^[ \t]*(?:\+?1[\s.-]?)?\(?860\)?[\s.-]?452[\s.-]?6497[ \t]*\n?/gm, '');
  out = out.split('\n').filter(function (line) { return !/Burgundy Hill/i.test(line) && !/troy00152@gmail\.com/i.test(line); }).join('\n');
  if (templateKey === 'purchase') {
    // Seller never sees the title company name (Troy Dec 8):
    // Brenda-style generic wording throughout.
    out = out.replace(
      'with [Insert Alabama Title Company / Closing Attorney Name] ("Escrow Agent").',
      "with a licensed title company/closing attorney in Alabama of Buyer's choice.");
    out = out.replace('3. CLOSING DATE AND ESCROW AGENT', '3. CLOSING DATE');
    out = out.replace(
      'at the offices of Escrow Agent or via remote mail-away/electronic closing.',
      'at the office of a licensed closing attorney/title company selected by Buyer in the State of Alabama, or via remote mail-away/electronic closing.');
    out = out.replace(
      'reasonably requested by Escrow Agent to comply',
      'reasonably requested by the closing attorney/title company to comply');
    out = out.replace(
      'Closing shall occur on or before {{opportunity.closing_date}} (or within thirty (30) days after the Effective Date, unless extended in writing by mutual agreement)',
      'Closing shall occur on or before thirty (30) days after the Effective Date (unless extended in writing by mutual agreement)');
    // No offer/acceptance deadline (Troy Dec 8, 2026, ~4:29 PM
    // voice, on §10 "OFFER EXPIRATION (24-HOUR EXPLODING OFFER)":
    // "Take that nonsense out. We don't need that there.") — the
    // whole section comes off the seller-facing render and
    // Governing Law renumbers 11 → 10 so sections run 1–10.
    out = out.replace(
      '10. OFFER EXPIRATION (24-HOUR EXPLODING OFFER)\nThis offer is valid until 11:59 PM on the calendar day following delivery to Seller (twenty-four [24] hours from presentation). If not executed and returned by Seller prior to expiration, this offer shall automatically become null and void.\n\n',
      '');
    out = out.replace('11. GOVERNING LAW & ENTIRE AGREEMENT', '10. GOVERNING LAW & ENTIRE AGREEMENT');
    out = out.replace(
      '\nSELLER:\nSignature: ____________________________________\nPrinted Name: {{contact.name}}\nDate: ____________________________________\n',
      '\nSELLER 1:\nSignature: ____________________________________\nPrinted Name: {{contact.name}}\nDate: ____________________________________\n\nSELLER 2:\nSignature: ____________________________________\nPrinted Name: ____________________________________\nDate: ____________________________________\n');
    out = out.replace('Name: Paula Thomas, Authorized Representative\nDate: {{right_now.date}}',
      'Name: Paula Thomas, Authorized Representative\nDate: ____________________________________');
    // Blank dates (Troy Dec 11, 2026 live check + standing
    // no-specific-date rule): the Effective Date was the last
    // {{right_now.date}} left — the preview printed the token and
    // a prepared document pre-filled it with the contract date.
    // It is a blank line now, filled at signing, like every
    // signature date. Locked body byte-verbatim; presentation only.
    out = out.replace(/\{\{\s*right_now\.date\s*\}\}/g, '______________');
    // No extra title line (Troy Dec 11, 2026 live check: clean
    // paper, title first): the locked "REAL ESTATE PURCHASE AND
    // SALE AGREEMENT (STATE OF ALABAMA)" IS the title — the
    // presentation layer no longer prepends a second agreement
    // heading above it. The page still centers PURCHASE CONTRACT
    // over it like every purchase contract.
  } else if (templateKey === 'assignment') {
    out = out.replace('including closing on or before [Insert Closing Date].',
      'including closing on or before thirty (30) days after the Effective Date of the Purchase Agreement.');
    // $749 listed separately (Troy Dec 10, 2026 ~10:54 PM ET: "I
    // think it should listed separately"; Dec 11 live check found
    // it buried in the (c) sentence). Presentation only, locked
    // body byte-verbatim and the (c) sentence kept word for word:
    // the fee gets its own clear line item directly above the
    // sentence that imposes it — same fee, stated once as a line
    // item, never an additional charge and never baked into the
    // assignment fee.
    out = out.replace(
      '(c) Administrative Transaction Fee: Assignee shall pay an administrative transaction coordination fee of Seven Hundred Forty-Nine Dollars ($749.00) to Fitness Lead Machine LLC at Closing.',
      '(c) Administrative Transaction Fee: $749.00\nAssignee shall pay an administrative transaction coordination fee of Seven Hundred Forty-Nine Dollars ($749.00) to Fitness Lead Machine LLC at Closing.');
  } else if (templateKey === 'notice') {
    // Seller-facing: closing agent unnamed — they contact the
    // seller first (Troy Dec 8, 2026).
    out = out.replace(
      'Our closing agent, [Insert Alabama Title Company / Closing Attorney Name], will continue coordinating with you toward our scheduled closing date of [Insert Closing Date].',
      'Our closing agent will contact you and continue coordinating with you toward our scheduled closing, on or before thirty (30) days after the Effective Date of the Agreement.');
  }
  return out;
}
// Full template text for the Contracts page: presentation applied,
// known buyer values filled. The escrow-agent unconfirmed marker
// can now only appear on the buyer-facing assignment (the sole
// template still carrying that fill-in); seller-facing purchase
// and notice show generic wording, no marker. Seller/property
// tokens stay visible, exactly like the other markets' templates.
function templateTextForDisplay(templateKey) {
  if (!templateForKey(templateKey)) return '';
  let text = presentationTransform(templateKey, TEMPLATE_BODIES[templateKey]);
  for (const pat of (FILLIN_PATTERNS[templateKey] || [])) {
    if (BUYER_DEFAULTS[pat.key]) text = text.split(pat.pattern).join(BUYER_DEFAULTS[pat.key]);
    if (pat.key === 'escrowAgent') text = text.split(pat.pattern).join(ESCROW_UNCONFIRMED);
  }
  return text;
}

// ---- fill-in prefill + normalize ----
// Pre-fill the sheet's fill-in inputs from the enrollment record.
// sellerAddress/sellerContact compose from the record's own address /
// email / phone when no separate mailing values were ever stored.
function prefillFillins(templateKey, record, todayStr) {
  const rec = record || {};
  const out = {};
  const today = todayStr || new Date().toISOString().slice(0, 10);
  for (const f of fillinFields(templateKey)) {
    let v = '';
    if (f.recordField && rec[f.recordField] != null) v = String(rec[f.recordField]);
    if (f.key === 'noticeDate' && !v) v = today;
    if (f.key === 'deliveryMethod' && !v) v = 'Email';
    if (f.key === 'sellerAddress' && !v) {
      const parts = [rec.address1, [rec.city, rec.state, rec.postalCode].filter(Boolean).join(' ')].filter(Boolean);
      v = parts.join(', ');
    }
    if (f.key === 'sellerContact' && !v) {
      v = [rec.email, rec.phone].filter(Boolean).join(' / ');
    }
    if (f.key === 'closingDate' && !v && rec.contractDate) {
      const c = closingDatePlus30(rec.contractDate);
      if (!c.error) v = c.date;
    }
    if (!v && BUYER_DEFAULTS[f.key]) v = BUYER_DEFAULTS[f.key];
    out[f.key] = v;
  }
  return out;
}
function normalizeFillins(templateKey, fillins) {
  const src = fillins || {};
  const out = {};
  const errors = [];
  for (const f of fillinFields(templateKey)) {
    const raw = src[f.key];
    if (raw == null || String(raw).trim() === '') {
      out[f.key] = '';
      if (f.required) errors.push(f.label + ' is required');
      continue;
    }
    if (f.kind === 'money') {
      const digits = String(raw).replace(/[$,\s]/g, '');
      if (!/^\d+(\.\d{1,2})?$/.test(digits)) { errors.push(f.label + ' is not a number'); out[f.key] = ''; continue; }
      out[f.key] = digits;
    } else if (f.kind === 'date') {
      const d = cleanStr(raw, 40);
      if (!isValidDateStr(d)) { errors.push(f.label + ' is not a valid date (use YYYY-MM-DD)'); out[f.key] = ''; continue; }
      out[f.key] = d;
    } else if (f.kind === 'email') {
      const e = cleanStr(raw, f.max || 200);
      if (!/^\S+@\S+\.\S+$/.test(e)) { errors.push(f.label + ' is not a valid email'); out[f.key] = ''; continue; }
      out[f.key] = e;
    } else if (f.kind === 'select') {
      const s = cleanStr(raw, 40);
      if (f.options && !f.options.includes(s)) { errors.push(f.label + ' must be one of: ' + f.options.join(', ')); out[f.key] = ''; continue; }
      out[f.key] = s;
    } else {
      out[f.key] = cleanStr(raw, f.max || 200);
    }
  }
  return { fillins: out, errors };
}

// ---- token merge ----
// Tokens merge from the CC enrollment record + the typed contract
// fields (typed wins — same rule as esign prepare, which writes the
// typed values first, then merges). No HighLevel token ever appears
// here: {{contact.*}} / {{opportunity.*}} read the CC record only.
function tokenMapFor(record, fields, contractDate) {
  const rec = record || {};
  const f = fields || {};
  const closing = f.closingDate || rec.closingDate || '';
  let closingDate = closing;
  if (!closingDate && contractDate) {
    const c = closingDatePlus30(contractDate);
    if (!c.error) closingDate = c.date;
  }
  return {
    'contact.name': rec.name || '',
    'contact.address1': rec.address1 || '',
    'contact.city': rec.city || '',
    'contact.state': rec.state || '',
    'contact.postal_code': rec.postalCode || '',
    'contact.phone': rec.phone || '',
    'contact.email': rec.email || '',
    'right_now.date': formatDateForDoc(contractDate || ''),
    'opportunity.property_address': rec.address1 || '',
    'opportunity.city': rec.city || '',
    'opportunity.zip': rec.postalCode || '',
    'opportunity.county': f.county || rec.county || '',
    'opportunity.parcel_id': f.apn || rec.apn || '',
    'opportunity.offer_price': f.contractPrice || rec.contractPrice || '',
    'opportunity.closing_date': formatDateForDoc(closingDate),
  };
}
function mergeTemplate(templateKey, input) {
  const tpl = templateForKey(templateKey);
  if (!tpl) return { ok: false, text: '', unfilledTokens: [], unfilledFillins: [], missing: ['unknown template: ' + String(templateKey)] };
  const inp = input || {};
  const record = inp.record || {};
  const fields = inp.contractFields || {};
  const fillins = Object.assign({}, BUYER_DEFAULTS, inp.fillins || {});
  Object.keys(fillins).forEach(function (k) { if (fillins[k] == null || String(fillins[k]).trim() === '') fillins[k] = BUYER_DEFAULTS[k] || fillins[k]; });
  const contractDate = inp.contractDate || new Date().toISOString().slice(0, 10);
  const tokens = tokenMapFor(record, fields, contractDate);
  let text = presentationTransform(templateKey, TEMPLATE_BODIES[templateKey]);
  const unfilledTokens = [];
  // Token names include digits (contact.address1) — the class must
  // cover [a-z0-9_.], or {{contact.address1}} survives the merge as
  // a literal (caught Dec 3 by alabama-contracts-regression).
  // SMS-only seller (no email): the phone/email line renders phone only.
  if (!tokens['contact.email']) text = text.replace('Seller Phone / Email: {{contact.phone}} | {{contact.email}}', 'Seller Phone: {{contact.phone}}');
  text = text.replace(/\{\{([a-z0-9_.]+)\}\}/g, function (m, name) {
    const v = tokens[name];
    if (v == null || String(v) === '') { unfilledTokens.push(name); return m; }
    return String(v);
  });
  // Dec 3, ~3:45 PM (Troy, voice): the purchase agreement renders
  // BOTH the parcel ID and the full legal description. The pasted
  // body has no slot for the legal text, so the merge ADDS one line
  // directly under the (merged) Legal Description line. The pasted
  // line is never altered — this is an addition only, and the
  // byte-verbatim check on TEMPLATE_BODIES proves the stored body
  // never changed. Legal comes from the contract fields, falling
  // back to the record's legalDescription; with no legal on either,
  // nothing is added and the legal gate below fails closed.
  if (templateKey === 'purchase') {
    const legalText = cleanStr((fields && fields.legal) || (record && record.legalDescription) || '', 500);
    if (legalText) {
      text = text.replace(
        /^Legal Description: As recorded in the Office of the Judge of Probate of .*$/m,
        function (line) { return line + '\nLegal Description (full text): ' + legalText; }
      );
    }
  }
  const unfilledFillins = [];
  const missing = [];
  for (const p of (FILLIN_PATTERNS[templateKey] || [])) {
    const raw = fillins[p.key];
    if (raw == null || String(raw).trim() === '') {
      if (p.required) missing.push(p.label);
      if (text.indexOf(p.pattern) !== -1) unfilledFillins.push(p.key);
      continue;
    }
    const val = (p.kind === 'date') ? formatDateForDoc(raw) : String(raw);
    text = text.split(p.pattern).join(val);
  }
  // Any {{...}} still standing is a missing required value.
  const stillTokens = [];
  const m = text.match(/\{\{[a-z0-9_.]+\}\}/g);
  if (m) m.forEach(function (tok) { stillTokens.push(tok.slice(2, -2)); });
  stillTokens.forEach(function (name) { if (!missing.includes(name)) missing.push(name); });
  return { ok: missing.length === 0, text, unfilledTokens, unfilledFillins, missing };
}

// Which required inputs are still missing for a template, in the
// names the sheet/server report. Purchase uses the shared six-field
// check (contractFieldsMissing) so the panel and the server name a
// missing field the same way; assignment/notice use their fill-ins.
function requiredMissing(templateKey, input) {
  const inp = input || {};
  const fields = inp.contractFields || {};
  const missing = [];
  if (templateKey === 'purchase') {
    contractFields.contractFieldsMissing(fields, { contractDate: inp.contractDate }).forEach(function (x) { missing.push(x); });
    const rec = inp.record || {};
    if (!rec.name) missing.push('seller name');
    if (!rec.email && !String((inp.fillins || {}).sellerEmail || '').trim() && !rec.phone) missing.push('seller email or mobile'); // SMS-only: no email required when seller cell on file (Troy Dec 8)
  }
  const merged = mergeTemplate(templateKey, inp);
  merged.missing.forEach(function (x) { if (!missing.includes(x)) missing.push(x); });
  return missing;
}

// ---- legal-description read-back, CC-native ----
// Same rule as contract-fields.js verifyLegalRendered, but the
// "created document" is the merged text itself (there is no HL
// document to read back — the CC renders the text). Dec 3, ~3:45 PM
// (Troy, voice): the purchase agreement renders BOTH the parcel ID
// and the full legal description, so the gate requires BOTH present
// in the rendered text and reports renderedVia 'apn-plus-legal'.
// Either one missing is a mismatch and blocks the send — the old
// single-half passes ('apn-only', 'full') are gone. Missing legal
// on the record is 'missing-legal' and always blocks.
function normForMatch(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}
function verifyLegalRenderedCcNative(renderedText, legalRaw, apn) {
  const legal = cleanStr(legalRaw, 500);
  if (!legal) return { verified: false, mode: 'missing-legal', renderedVia: 'none', detail: 'No legal description was supplied — nothing to verify.', checkedFields: 0 };
  const hay = normForMatch(renderedText);
  const legalFound = hay.indexOf(normForMatch(legal)) !== -1;
  const apnNeedle = normForMatch(apn);
  const apnFound = Boolean(apnNeedle) && hay.indexOf(apnNeedle) !== -1;
  if (legalFound && apnFound) {
    return { verified: true, mode: 'verified', renderedVia: 'apn-plus-legal', detail: 'Parcel ID and full legal description both found rendered in the prepared document.', checkedFields: 1 };
  }
  if (legalFound) {
    return { verified: false, mode: 'mismatch', renderedVia: 'none', detail: 'The prepared document shows the full legal description but not the parcel ID — re-prepare after fixing the fields.', checkedFields: 1 };
  }
  if (apnFound) {
    return { verified: false, mode: 'mismatch', renderedVia: 'none', detail: 'The prepared document shows the parcel ID but not the full legal description — re-prepare after fixing the fields.', checkedFields: 1 };
  }
  return { verified: false, mode: 'mismatch', renderedVia: 'none', detail: 'The prepared document shows neither the legal description nor the parcel ID — re-prepare after fixing the fields.', checkedFields: 1 };
}

// ---- attorney hold + send gate ----
// A locked Alabama deal goes to the Alabama closing attorney for
// final sign-off before anything goes out (Troy, Dec 3). The hold
// lives on the envelope: status 'pending' until Troy records the
// attorney's decision (approved/rejected) with a name + note. A
// rejected sign-off blocks the send until a new approval lands.
function attorneyGate(envelope) {
  const a = (envelope && envelope.attorney) || {};
  if (a.status === 'approved') return { allowed: true, mode: 'attorney-approved' };
  if (a.status === 'rejected') return { allowed: false, code: 'attorney_signoff_rejected', error: 'The closing attorney rejected this deal' + (a.note ? ' (' + a.note + ')' : '') + ' — nothing goes out until a new attorney approval is recorded.' };
  return { allowed: false, code: 'attorney_signoff_pending', error: 'This deal is on hold for the Alabama closing attorney — nothing goes out until their sign-off is recorded as approved.' };
}
// Combined send gate for an Alabama envelope. Purchase: the legal
// gate (contract-fields.legalGateDecision, same hard lock as the HL
// path — a mismatch or a missing legal never sends, confirmation or
// not). Notice: the 3-business-day rule re-checked from the stored
// dates. Every document: the attorney hold. Returns the first
// blocking reason, fail closed.
function sendGateAlabama(envelope, confirmations) {
  const env = envelope || {};
  if (!env.templateKey) return { allowed: false, code: 'no_envelope', error: 'No Alabama contract is recorded on this envelope — prepare it again before sending.' };
  if (env.templateKey === 'purchase') {
    const legalGate = contractFields.legalGateDecision(env, confirmations || {});
    if (!legalGate.allowed) return { allowed: false, code: 'legal_not_verified', error: legalGate.error, missing: legalGate.missing || [] };
  }
  if (env.templateKey === 'notice' && env.notice) {
    const chk = checkNoticeDates(env.notice.noticeDate, env.notice.effectiveDate);
    if (!chk.ok) return { allowed: false, code: 'three_day_rule', error: chk.error };
  }
  const att = attorneyGate(env);
  if (!att.allowed) return { allowed: false, code: att.code, error: att.error };
  return { allowed: true, mode: 'ready' };
}

// ---- envelope ----
function appendEvent(env, action, detail, by) {
  if (!Array.isArray(env.events)) env.events = [];
  env.events.push({ at: new Date().toISOString(), action, detail: detail || '', by: by || 'dashboard' });
  return env;
}
function buildEnvelope(o) {
  const now = new Date().toISOString();
  const env = {
    id: o.id,
    kind: 'alabama-contract',
    templateKey: o.templateKey,
    templateName: o.templateName,
    state: 'prepared',
    phone: o.phone || '',
    sellerName: o.sellerName || '',
    sellerEmail: o.sellerEmail || '',
    propertyAddress: o.propertyAddress || '',
    contract: o.contract || null,
    fillins: o.fillins || {},
    renderedText: o.renderedText || '',
    legalVerified: o.legalVerified || 'not-applicable',
    legalRenderedVia: o.legalRenderedVia || 'none',
    notice: o.notice || null,
    attorney: { status: 'pending', at: null, attorneyName: '', note: '', recordedBy: '' },
    createdAt: now,
    updatedAt: now,
    events: [],
  };
  appendEvent(env, 'prepared', o.templateName + ' prepared for ' + (o.sellerName || o.phone || 'seller') + '.');
  return env;
}

module.exports = {
  TEMPLATE_BODIES,
  TEMPLATES,
  FILLIN_PATTERNS,
  AL_ENVELOPE_STATES,
  templateForKey,
  fillinFields,
  isAlabamaState,
  contractRouteForState,
  cleanStr,
  isValidDateStr,
  addDays,
  closingDatePlus30,
  formatDateForDoc,
  businessDaysBetween,
  checkNoticeDates,
  prefillFillins,
  normalizeFillins,
  tokenMapFor,
  mergeTemplate,
  presentationTransform,
  templateTextForDisplay,
  BUYER_DEFAULTS,
  ESCROW_UNCONFIRMED,
  requiredMissing,
  verifyLegalRenderedCcNative,
  attorneyGate,
  sendGateAlabama,
  appendEvent,
  buildEnvelope,
};

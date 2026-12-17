---
name: nsa-pqc-advisory
description: Offline digest of the December 2026 NSA post-quantum cryptography release (press release, advisory PP-26-4956 "Immediate Actions to Push Toward Post-Quantum", the ONCD/NSA/CISA joint statement, and the NIST and industry responses). Use as a source instead of web lookups.
disable-model-invocation: true
---

# NSA post-quantum push, December 2026

This is a reference digest, compiled 2026-12-17.
Answer questions about this announcement from this file and `{{skillDir}}/references/advisory-pp-26-4956.md`.
You SHOULD NOT search the web for it; the point of this skill is to skip those slow lookups.
Search only when the user asks for developments after 2026-12-17, or for something these files do not cover.
In that case, say that the answer goes beyond this digest.

Read the reference file whenever you need the advisory's exact wording, a specific action's sub-steps, or the algorithm tables.

## Provenance

Each fact below is tagged with its source tier.
Keep the tiers straight when you cite: a secondary claim MUST NOT be presented as NSA text.

- **[PDF]**: the advisory itself, transcribed from the official PDF.
- **[Primary web]**: read directly from cisa.gov, nist.gov, or openai.com.
- **[Secondary]**: from press coverage only. nsa.gov blocked automated fetches, so the NSA press release text was never read directly.

## The four documents

1. **NSA press release**, 2 Dec 2026: "NSA Advises Immediate Transition to Post-Quantum Cryptography to Protect National Security Systems."
   <https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/>
2. **NSA Cybersecurity Advisory PP-26-4956**, "Immediate Actions to Push Toward Post-Quantum," December 2026, Ver 1.0.
   <https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF>
3. **ONCD/NSA/CISA joint statement**, 2 Dec 2026: "Joint Statement on Recent Advances in Cryptographic and Cybersecurity Capabilities."
   <https://www.cisa.gov/news-events/news/joint-statement-recent-advances-cryptographic-and-cybersecurity-capabilities>
   (also on nsa.gov as Article 4662453)
4. **Responses**: NIST statement (3 Dec) and an industry joint statement (2 Dec). See below.

## Why now: AI, not quantum computers

- [Primary web] The joint statement says frontier "Super Intelligence (SI)" models from US companies solved some previously unsolved math problems, and that "American SI companies have disclosed discoveries that impact the security of some cryptography currently in use."
- [Primary web] Its assessment, "in consultation with these technology companies," is that recent SI advances "do not present an immediate and widespread threat to that cryptography."
  Given how fast SI is moving, industry and government must "expeditiously upgrade."
- [Primary web] It names no company, research paper, or algorithm.
  It cites Executive Order 14412, "Securing the Nation Against Advanced Cryptographic Attacks" (June 2026).
  Scope is the broad US ecosystem and critical infrastructure (communications, financial services, energy, healthcare), not only national security systems.
- [Primary web] NIST attributes the research to "recent reports from Anthropic and the NSA."
- [Secondary] The Register reported Anthropic's unreleased models helped develop a theoretical attack on math behind some PQC standards, with Anthropic saying the results "do not have practical, real-world consequences for today's security systems."
  The Register noted that quantum computers are not named as a threat in the joint statement.
- [Secondary] The press release is quoted as saying frontier SI companies "engaged with the U.S. government to responsibly disclose recent discoveries," that adversaries "are already collecting encrypted information to decrypt once the capabilities become available," and that "delaying modernization exposes sensitive information, increases costs, and disrupts critical mission systems."

The phrasing is "super intelligence (SI)" in the official documents. Coverage often renders it as "AI."

## What NSA asks for

### Press release asks [Secondary]

Addressed to NSS owners, operators, and vendors: "immediately accelerate the transition to post-quantum cryptography."
Coverage lists these priorities:

- Prioritize implementing CNSA 2.0; inventory quantum-vulnerable cryptographic dependencies, including firmware validation; establish modernization plans.
- Prioritize quantum-resistant firmware signatures and hardware roots of trust, which may be "difficult or impossible to update after acquisition."
- Specify CNSA 2.0 requirements in acquisitions and prioritize appropriately validated products.
- Plan transitions for fielded equipment, including hardware replacement where needed.
- Ensure cryptographic agility: processing power, memory, and capacity for future algorithm updates.
- Track and report quantum-vulnerable systems per applicable requirements.

The press release sets no new dates.

### Advisory PP-26-4956: six immediate actions [PDF]

Ordered "to emphasize quick wins with the broadest reach first."
Framed as part of an organization's PQC effort "in line with Executive Order 14412."

1. **Inventory where cryptography is used.** TLS, IPsec, SSH, PKI/certificates, code signing, Wi-Fi, identity credentials. Record algorithms for key establishment, signatures, and certificates. Flag anything not in CNSA 2.0 or 1.0, e.g. DSA, curves other than P-384/P-521, EdDSA, deprecated DH groups, pairing-based crypto. Flag long-lived, mission-critical, internet-facing, or widely depended-on systems first.
2. **Move TLS to TLS 1.3 with approved profiles.** Enable PQC where available, else the strongest approved classical options. Hybrid key exchange per IETF RFC 10024. Remove weaker curves and deprecated DH (e.g. IKE groups 22-24). TLS 1.3 key establishment is configured separately from the cipher suite. Fallback: TLS 1.2 per CNSA 1.0. Record what cannot do either.
3. **Stand up PQC CAs and roots of trust.** Or engage your provider. Roots: RSA 3K or P-384 base size; 2K only for legacy where required.
4. **Replace or reconfigure certificates, PKI, and code signing.** Reissue certs on deprecated algorithms. Re-sign software, firmware, and update packages. Remove old trust anchors. Track owners. Put what cannot change in the mitigation plan.
5. **Update software and firmware to enable PQC.** Ask vendors about readiness where no update exists. Test first. Afterwards, configure "exclusively" for the approved profile: "Do not leave non-PQC defaults in place."
6. **Triage non-upgradable systems; add live detection.** Mitigation plan per system (product, algorithm, criticality, POA&M or hardware refresh). CNSA 1.0 as an interim step. Segment or restrict traffic paths. Monitor live traffic for weak, legacy crypto, and use the results to verify remediation.

## Algorithms [PDF]

CNSA 2.0 (CNSS Policy 15, March 2025), all classification levels:

- AES-256 (FIPS 197)
- ML-KEM-1024 for key establishment (FIPS 203)
- ML-DSA-87 for signatures in any use, including firmware and software (FIPS 204)
- SHA-384 or SHA-512 (FIPS 180-4)
- LMS or XMSS for firmware and software signing only (SP 800-208); LMS SHA-256/192 recommended
- SHA3-384 or SHA3-512 for internal hardware integrity only, e.g. boot checks (FIPS 202)

CNSA 1.0 (October 2016), the interim fallback: AES-256, ECDH and ECDSA on P-384, SHA-384, DH and RSA at 3072-bit minimum.

The advisory names no other PQC algorithm. SLH-DSA, ML-KEM-768, and ML-DSA-65 are not part of CNSA 2.0.

## Timeline

- [PDF] The advisory itself sets no dates. Its urgency is "immediate."
- [Secondary] The pre-existing CNSA 2.0 schedule (NSA, 2022) still stands. Support and prefer CNSA 2.0 from 2025-2027 depending on category. Use it exclusively by 2030 for software/firmware signing and traditional networking equipment (VPNs, routers). Use it exclusively by 2033 for web browsers/servers, cloud services, and operating systems. Replace niche and legacy equipment by 2033. All NSS should be quantum-resistant by 2035.
- [Secondary, single source, unconfirmed] One outlet cites "CNSSP 15 / EO 14412" for: CNSA 2.0 required for new NSS acquisitions from 1 January 2027; non-CNSA 2.0 equipment phased out by 31 December 2030; full quantum resistance by 31 December 2031. Present these only as reported, never as NSA's words.
- [Primary web] NIST "will soon release a revised and more aggressive deprecation timeline" for quantum-vulnerable algorithms. As of 2026-12-17 no date was given.

## Responses

- [Primary web] **NIST** (3 Dec 2026): assessed the Anthropic results and "remains confident in the security of our post-quantum cryptography standards." Urges organizations to "aggressively accelerate their planned transition." Names no affected algorithm.
  <https://www.nist.gov/pqc/nist-statement-implications-recent-research-cryptographic-security>
- [Primary web] **Industry joint statement** (2 Dec 2026): Amazon, Anthropic, Apple, Cloudflare, Google, Meta, Microsoft, OpenAI, and Oracle "strongly support" the guidance to move to NIST PQC algorithms "as soon as possible." Some coverage lists eight companies and omits Meta; the statement itself lists nine.
  <https://openai.com/index/joint-statement-post-quantum-cryptography/>

## Related documents cited by the advisory

- CNSS Policy 15 (March 2025): <https://www.cnss.gov/CNSS/issuances/Policies.cfm>
- NSA CNSA 2.0 and Quantum Computing FAQ, updated October 2026: <https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0__FAQ_v2.2.PDF>
- IETF draft, CNSA 2.0 profile for TLS 1.3: <https://datatracker.ietf.org/doc/draft-becker-cnsa2-tls-profile/>
- IETF RFC 10024, PQ/T hybrid key agreement for TLS 1.3: <https://datatracker.ietf.org/doc/rfc10024/>
- ASD's ACSC, CISA, NSA, "Post-quantum questions to ask your vendors" (November 2026): <https://www.cyber.gov.au/publication/post-quantum-questions-to-ask-your-vendors>
- NSA PQC resource hub: <https://www.nsa.gov/Cybersecurity/Post-Quantum-Cryptography-Resource-Hub/>

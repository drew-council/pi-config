# NSA Cybersecurity Advisory: Immediate Actions to Push Toward Post-Quantum

Transcribed from the official PDF, `CSA_Immediate_Actions_Push_Toward_PQC.pdf`.
Identifier: PP-26-4956, December 2026, Ver 1.0.
Wording is the advisory's own.
Bracketed numbers cite the Resources section at the end.

## Introduction

As organizations push to post-quantum cryptography (PQC)¹, there are various steps between planning and fully transitioned that can provide interim security boosts.
The following actions are ordered to emphasize quick wins with the broadest reach first:
starting with gaining visibility, updating TLS and trust/signing dependencies, enabling needed capabilities through updates and upgrades, and containing what cannot yet be remediated.

These actions need to be part of the organization's planned, coordinated effort in accelerating PQC transition in line with Executive Order 14412.

¹ The Commercial National Security Algorithm Suite 2.0 (CNSA 2.0) is the suite of post-quantum cryptography (PQC) approved for national security systems (NSS). When noting PQC throughout, CNSA 2.0 is the guidance specific for NSS. [1], [2]

## 1) Inventory where cryptography is currently used

Prioritize completing the identification of where algorithms are used that need to be replaced or hardened.
This inventory gives every subsequent action a target list and helps prioritize the broadest-reach systems first. [3]

- Enumerate internet-facing and internal systems that use cryptography, including TLS, IPsec, SSH, PKI/certificates, code signing, Wi-Fi, and identity credentials.
- Record which algorithms each system uses for **key establishment**, **signatures**, and **certificates**, particularly checking for algorithms not approved in CNSA 2.0 or CNSA 1.0 (e.g., DSA, elliptic curves other than P-384 or P-521 for ECDH or ECDSA, EdDSA, deprecated Diffie-Hellman groups, pairing-based cryptography).
- Flag systems with data needing long term protection that are mission critical, internet-facing, or widely depended on by others.
- Produce a simple list of products (make/model/patch level), owners, and where the algorithms are operationally used.
- Use this inventory to prioritize remediation of the flagged systems first.

## 2) Move TLS services to TLS 1.3 with approved crypto profiles

Transport Layer Security (TLS) is the broadest-reach protocol in environments for many organizations.
Updating TLS servers often delivers immediate risk reduction through configuration changes without waiting on major redesigns and without significant vendor dependencies.

- Identify all TLS-enabled servers and load balancers from the inventory.
- Upgrade and configure them, where possible, to use TLS 1.3². [4] This includes:
  - Enabling PQC settings where available; otherwise configure to the strongest approved classical options. See the Appendix for CNSA 1.0-approved algorithms.
    - If needing a hybrid key exchange, configure according to IETF RFC 10024 specifications. [5]
  - Removing all weaker elliptic-curve and deprecated DH options (e.g., IKE groups 22-24) from cipher suite and key exchange preferences.
  - Validating the resulting server configuration and documenting the change.
- Where TLS 1.3 is not possible, ensure use of TLS 1.2 and follow CNSA suite 1.0 guidelines.
- Record servers that cannot update to TLS 1.3 or TLS 1.2 and include them in the mitigation plan.

² Note that TLS 1.3 selects algorithms differently than TLS 1.2. In particular, the key establishment mechanism must be separately configured.

## 3) Stand up PQC Certificate Authorities and roots of trust

To use PQC, organizations must have updated infrastructure in place that can process the cryptography.
For organizations who do not manage their own infrastructure, engage with the relevant provider on updated certificate authorities (CAs) and roots of trust.
Verify the use of RSA 3K³ or P-384 as the base size for roots when updating infrastructure.

³ 2K may be required for legacy support in certain instances.

## 4) Replace or reconfigure certificates, PKI, and code signing

Certificates and signatures are a common dependency across many systems.
Updating them reaches identity, TLS, software distribution, and trust chains all at once.

- Review all X.509 certificates, certificate authorities, trust chains, ICAM identities, and other credentials in use.
- Replace or reissue certificates that rely on deprecated algorithms with approved algorithms and PQC algorithms as new hardware allows.
- Re-sign software, firmware, and update packages using the new algorithms. Install necessary software, firmware, and update packages from external vendors to ensure that systems recognize future updates signed with the new certificates.
- Update configurations to remove references to old certificate chains or trust anchors.
- Track which teams own each certificate or signing process so renewals and future updates stay aligned.
- Include any credentials that cannot be updated in the mitigation plan.

## 5) Update and upgrade software and firmware to enable PQC

Many immediate implementations depend on features already available in vendor or product updates.
Applying those updates can unlock TLS, IPsec, certificate, and code-signing changes with minimal engineering.

- For each product, update software or firmware to enable PQC if available.
  - For products with no available updates, contact vendors to assess products' PQC readiness to assist in procurement and other decisions within mitigation plans. [6]
- Prioritize updates for widely deployed products, internet-facing systems, and shared infrastructure.
- Apply the update in a test environment where possible, prior to production.
- After upgrading, configure the product to exclusively use the approved cryptography profile. Do not leave non-PQC defaults in place.
- Record products that cannot be upgraded as a risk and escalate them to the mitigation plans.

## 6) Triage non-upgradable systems and add live detection for residual weak cryptography

Some systems cannot be remediated immediately.
Teams can still make progress by isolating those systems and monitoring for lingering weak algorithms in live traffic.

- Identify any remaining systems in the inventory that cannot currently be appropriately configured or upgraded.
- Starting with the highest-use, highest-impact systems, create a simple mitigation plan that includes the product, affected algorithm, mission criticality, and proposed path forward (e.g., plan of action and milestones [POA&M], hardware refresh, or both).
  - An interim solution may be to update to use CNSA 1.0 algorithms. See the Appendix for details.
- Apply isolation measures everywhere practical, such as segmenting the system or restricting the traffic path.
- Deploy live traffic detection tuned to identify weak, legacy cryptography still in use.
- Use the detection results to drive follow-on remediation and verify that changes are having the intended effect.
- Use the inventory and mitigation plans to prioritize future upgrades.

## Resources

1. Committee on National Security Systems. CNSS Policy 15: Use of Public Standards for Secure Information Sharing. March 2025. <https://www.cnss.gov/CNSS/issuances/Policies.cfm>
2. NSA. CNSA 2.0 and Quantum Computing FAQ. October 2026. <https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0__FAQ_v2.2.PDF>
3. CISA, NSA, NIST. Strategy for Migrating to Automated Post-Quantum Cryptography Discovery and Inventory Tools. 2023. <https://www.cisa.gov/resources-tools/resources/quantum-readiness-migration-post-quantum-cryptography>
4. IETF. Internet-Draft: Commercial National Security Algorithm (CNSA) Suite 2.0 Profile for TLS 1.3. 2026. <https://datatracker.ietf.org/doc/draft-becker-cnsa2-tls-profile/>
5. IETF. RFC 10024: Post-Quantum Traditional (PQ/T) Hybrid Key Agreement Mechanisms for TLS 1.3. <https://datatracker.ietf.org/doc/rfc10024/>
6. ASD's ACSC, CISA, NSA. Post-quantum questions to ask your vendors: Evaluating third-party readiness for post-quantum cryptography. 2026. <https://www.cyber.gov.au/publication/post-quantum-questions-to-ask-your-vendors>

## Appendix: CNSA 2.0 and CNSA 1.0 Algorithms

### Table I: CNSA 2.0 algorithms from CNSS Policy 15 (March 2025)

General purpose algorithms:

- **AES**: symmetric block cipher for information protection. FIPS PUB 197. Use 256-bit keys for all classification levels.
- **ML-KEM** (previously CRYSTALS-Kyber): asymmetric algorithm for key establishment. FIPS PUB 203. ML-KEM-1024 for all classification levels.
- **ML-DSA** (previously CRYSTALS-Dilithium): asymmetric algorithm for digital signatures in any use case, including signing firmware and software. FIPS PUB 204. ML-DSA-87 for all classification levels.
- **SHA**: algorithm for computing a condensed representation of information. FIPS PUB 180-4. Use SHA-384 or SHA-512 for all classification levels.

Algorithms allowed in specific applications:

- **LMS and XMSS**: asymmetric algorithms for digitally signing firmware and software. NIST SP 800-208. All parameters approved for all classification levels. LMS SHA-256/192 is recommended.
- **SHA-3**: algorithm for computing a condensed representation of information as part of hardware integrity. FIPS PUB 202. SHA3-384 or SHA3-512 allowed for internal hardware functionality only (e.g., boot-up integrity checks).

### Table II: CNSA 1.0 algorithms from CNSS Policy 15 (October 2016)

- **AES**: symmetric block cipher. FIPS PUB 197. 256-bit keys for all classification levels.
- **ECDH**: key establishment. NIST SP 800-56A. Curve P-384 for all classification levels.
- **ECDSA**: digital signatures. FIPS PUB 186-4. Curve P-384 for all classification levels.
- **SHA**: hashing. FIPS PUB 180-4. SHA-384 for all classification levels.
- **DH**: key establishment. IETF RFC 3526. Minimum 3072-bit modulus for all classification levels.
- **RSA**: key establishment. NIST SP 800-56B (printed as "FIPS SP 800-56B"). Minimum 3072-bit modulus for all classification levels.
- **RSA**: digital signatures. FIPS PUB 186-4. Minimum 3072-bit modulus for all classification levels.

## Back matter

- **Purpose**: "This document was developed in furtherance of NSA's cybersecurity and super intelligence (SI) missions, including its responsibilities to identify and disseminate threats to National Security Systems, Department of War, and Defense Industrial Base information systems, and to develop and issue cybersecurity specifications and mitigations. This information may be shared broadly to reach all appropriate stakeholders."
- **Contact**: CybersecurityReports@nsa.gov (report feedback); DIB_Defense@cyber.nsa.gov (Defense Industrial Base); MediaRelations@nsa.gov, 443-634-0721 (press).

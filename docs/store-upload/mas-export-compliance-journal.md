# Rocktier Journal — BIS 自分类报告材料（MAS 上架用）

> 用途：Journal 使用自研落盘加密（AES-256-GCM），Info.plist 如实声明 `ITSAppUsesNonExemptEncryption = true`。
> App Store Connect 上传因此要求匹配的出口合规文稿。本文件是按美国 BIS「自分类报告（self-classification report）」
> 要求准备的正文，可直接作为邮件发送；同时列出 ASC 问卷应选项。
> 提交对象：`crypt@bis.doc.gov` 与 `enc@nsa.gov`（年度自分类，保存回执/回信作为 ASC 文稿）。

## 1. 公司与产品信息（发送前补齐地址与联系人）

- Reporting company: 武汉汉阳罗克网络科技工作室（个体工商户）(Wuhan Hanyang Rock Network Technology Studio, sole proprietorship)
- Unified Social Credit Code: 92420105MAKQ7GRG13
- Address: 湖北省武汉市汉阳区江堤街道江宁社区梅林六街11号6栋1单元26楼2604
- Legal representative (经营者): 党磊 (Dang Lei)
- Contact: 党磊, hello@rocktier.com / danglei328@163.com
- Product: Rocktier Journal
- Platforms: macOS 12.0+ (Mac App Store build 0.2.26)
- Distribution: Apple App Store, all regions except mainland China
- HS classification: 8523.49 / software (示例，由申报方确认)

## 2. 加密功能描述（与源码一致）

Rocktier Journal stores diary entries as encrypted files on the user's own Mac. No diary content is
transmitted over a network; the app contains no telemetry, no cloud sync and no key escrow.

Cryptographic items implemented in the app (RustCrypto crates):

| Function | Algorithm / parameters |
|---|---|
| Content encryption | AES-256-GCM (96-bit random nonce per record) |
| Password-based key derivation | PBKDF2-HMAC-SHA256, 200,000 iterations, 16-byte random salt |
| Integrity / digest | SHA-256 |
| Key hierarchy | Random 32-byte DEK wrapped by a KEK derived from the user password; a second KEK derived from a 25-character recovery code wraps the same DEK |
| Random source | Operating-system CSPRNG (`rand` crate backed by `getrandom`) |

The encryption protects data at rest only. There is no custom network protocol, no VPN, no
cryptographic hardware and no key generation service.

## 3. 分类结论（建议）

- ECCN: **5D992.c** — mass-market encryption software, self-classified under 15 CFR 740.17(b)(1).
- No CCATS is requested; the report below is the documentation retained for App Store Connect.
- Annual self-classification report date: 〔提交日期 YYYY-MM-DD〕

## 4. 邮件正文（可直接发送）

Subject: Annual Self-Classification Report — Rocktier Journal (5D992.c)

To: crypt@bis.doc.gov, enc@nsa.gov

```
Company: Wuhan Hanyang Rock Network Technology Studio
Address: Room 2604, Unit 1, Building 6, No. 11 Meilin 6th Street, Jiangning Community, Jiangdi Street, Hanyang District, Wuhan, Hubei, China
Unified Social Credit Code: 92420105MAKQ7GRG13
Contact: Dang Lei (operator), danglei328@163.com, +86 177 7141 1681

Product: Rocktier Journal (macOS application, version 0.2.26)
ECCN: 5D992.c (mass-market encryption software, 15 CFR 740.17(b)(1))

Description of encryption:
Rocktier Journal is an offline diary application. User entries are encrypted at rest with
AES-256-GCM using 96-bit random nonces. The content-encryption key is generated from the
operating-system CSPRNG and is wrapped by a key-encryption key derived from the user's
password with PBKDF2-HMAC-SHA256 (200,000 iterations, 16-byte salt). A recovery code
provides a second, independent KEK for the same data key. SHA-256 is used for integrity
checks. All cryptographic functions are provided by the RustCrypto libraries (aes-gcm,
pbkdf2, sha2, rand/getrandom). The application uses no proprietary cryptographic algorithm,
no network transmission of journal content, no key escrow, and no hardware security module.

The product is distributed through the Apple App Store. This report is submitted as the
annual self-classification required for mass-market encryption products.

Sincerely,
Dang Lei
```

## 5. App Store Connect 操作

1. 收到 BIS 回执后，在 ASC → App 合规/出口合规处选择「使用非豁免加密」，ECCN 填 `5D992`，
   附上自分类报告提交日期与回执编号（如有）。
2. 若 Transporter 仍要求 build 内的编号，将 Apple 给出的合规编号写入
   `apps/journal/src-tauri/Info.plist` 的 `ITSEncryptionExportComplianceCode`（或
   在 ASC 的版本出口合规问卷保存后由 Apple 下发），重新 `build-appstore.sh sign` 后上传。
3. 保留 BIS 回执至少 5 年（自分类报告的保留义务）。

## 6. 仍需你提供

- 已补：统一社会信用代码、注册地址、经营者；
- 仍需：确认「5D992.c 自分类」口径（法务声明由你签发），以及是否已有 BIS 回执/ERN。

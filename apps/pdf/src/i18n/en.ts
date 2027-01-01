export const en = {
  appName: 'PDF Editor',
  tagline: 'Edit PDFs. Fast, private, no internet needed.',

  toolbar: {
    open: 'Open',
    save: 'Save',
    saveAs: 'Save as',
    merge: 'Merge',
    split: 'Split',
    extract: 'Extract',
    rotateLeft: 'Rotate left',
    rotateRight: 'Rotate right',
    delete: 'Delete',
    close: 'Close',
    theme: 'Theme',
    language: 'Language',
    copyText: 'Copy text',
    exportImages: 'To images',
    exportLongImage: 'Long image',
    imageify: 'Image-only PDF',
    imagesToPdf: 'Images to PDF',
    extractImages: 'Extract embedded images',
    crop: 'Crop pages',
    metadata: 'Document properties',
    reveal: 'Reveal in Finder / Explorer',
    reopenLast: 'Reopen last closed (Cmd/Ctrl+Shift+T)',
    sign: 'Stamp',
    digitalSign: 'Digital signature',
    security: 'Password protection',
    compress: 'Compress',
    fillForm: 'Fill form',
    flatten: 'Flatten',
    markdown: 'To Markdown',
    stamp: 'Page numbers',
    extractPages: 'Extract pages',
    undo: 'Undo (Cmd/Ctrl+Z)',
    redo: 'Redo (Cmd/Ctrl+Shift+Z)',
    undoNamed: 'Undo {action} (Cmd/Ctrl+Z)',
    redoNamed: 'Redo {action} (Cmd/Ctrl+Shift+Z)',
    toolsLabel: 'Tools',
    find: 'Find',
    more: 'More',
    // 更多菜单的三组标题（R5）：只做分区，不是可点项。
    groupPages: 'Pages',
    groupDoc: 'Document',
    groupExport: 'Export',
  },

  history: {
    deletePages: 'delete pages',
    rotatePages: 'rotate pages',
    movePage: 'reorder pages',
    cropPages: 'crop pages',
    setMetadata: 'edit metadata',
    stamp: 'stamp',
    redact: 'redact',
    addMarkup: 'markup',
    addNote: 'note',
    addSignature: 'signature image',
    setFormValues: 'form edit',
    flatten: 'flatten',
  },

  cmdk: {
    placeholder: 'Type a command, or a shortcut…',
    empty: 'No matching command',
    groupFile: 'File',
    groupEdit: 'Edit',
    groupPages: 'Pages',
    groupDoc: 'Document',
    groupView: 'View',
    groupRecent: 'Recent',
    groupApp: 'App',
    openRecent: 'Open {name}',
    langToEn: 'Switch to English',
    langToZh: '切换为中文',
    share: 'Share…',
    website: 'Rocktier website',
  },

  // 主题按钮两态文案（2026-11-15 取消「跟随系统」）。title = 「Theme · Light」
  theme: {
    mode: {
      light: 'Light',
      dark: 'Dark',
    },
  },

  empty: {
    title: 'Drop a PDF to begin',
    subtitle: 'Everything happens on your device. No uploads, no accounts, no internet.',
    browse: 'Choose a PDF',
    trySample: 'Try a sample',
    hint: 'or press Ctrl/Cmd + O',
    recent: 'Recent',
    clear: 'Clear',
    opening: 'Opening…',
  },

  rail: {
    pages: 'Pages',
    page: 'Page',
  },

  grid: {
    title: 'Page grid',
    selected: '{count} selected',
    hint: 'Click to select, Shift-click for a range, double-click to read',
    all: 'Select all',
    none: 'Clear',
    exit: 'Reading view',
  },

  tool: {
    close: 'Close panel',
  },

  /* 生成新文件之后的收尾条（压缩 / 合并 / 拆分共用）。 */
  result: {
    /** Only shown when there is more than one file, so it stays plural. */
    files: '{count} files',
    relay: 'Open result here and keep editing',
    done: 'Done',
  },

  status: {
    ready: 'Ready',
    working: 'Working',
    error: 'Error',
    unsaved: 'Unsaved changes',
    saved: 'Saved',
    pages: 'pages',
    pageOf: 'Page {page} of {total}',
  },

  inspector: {
    label: 'Document inspector',
    document: 'Document',
    pages: 'Pages',
    size: 'File size',
    pageSize: 'Current page',
    state: 'State',
    readOnly: 'Read-only',
    editable: 'Editable',
    signature: 'Digital signature',
    signedBadge: 'Signed',
    unsignedBadge: 'Unsigned',
    signedBody: 'A cryptographic signature is attached. Editing the document will break it.',
    unsignedBody: 'No cryptographic signature attached.',
    sign: 'Sign',
    verify: 'Verify',
    offlineNote: 'Signing and verification run entirely on this device.',
    selection: 'Selection',
    selectionCount: '{count} selected',
    noSelection: 'Select pages in the thumbnail rail.',
    tools: 'Tools',
  },

  merge: {
    title: 'Merge PDFs',
    add: 'Add files',
    empty: 'No files added yet.',
    hint: 'Pages are appended in the order added. To change it, remove a file and add it again.',
    output: 'Save as',
    cancel: 'Cancel',
    run: 'Merge',
    done: 'Merged into {name}',
    needTwo: 'Pick at least two PDFs to merge',
    needOutput: 'Choose where to save the merged file',
    failed: 'Merge failed',
  },

  split: {
    title: 'Split PDF',
    mode: 'Mode',
    everyPage: 'Every page → its own file',
    everyN: 'Every N pages',
    ranges: 'Custom ranges',
    nPages: 'Pages per file',
    rangesPlaceholder: 'e.g. 1-3, 5, 8-',
    output: 'Output folder',
    choose: 'Choose…',
    cancel: 'Cancel',
    run: 'Split',
    done: 'Created {count} files',
    needOutput: 'Choose an output folder',
    failed: 'Nothing was written — check the page range',
    scope: 'Cutting {count} pages into separate files',
    parts: '{count} files will be created',
    noPreview: 'Range not understood yet — no cut lines drawn',
    /* Many files come out of a split, so the button names which one it opens. */
    openFirst: 'Open the first file here',
  },

  zoom: {
    in: 'Zoom in',
    out: 'Zoom out',
    fit: 'Fit width',
    actual: 'Actual size',
  },

  find: {
    placeholder: 'Find in document',
    prev: 'Previous match',
    next: 'Next match',
    close: 'Close',
    none: 'No matches',
  },

  markup: {
    highlight: 'Highlight',
    underline: 'Underline',
    strikeout: 'Strikeout',
    note: 'Note',
    hint: 'Drag across the text you want to mark up',
    done: 'Markup added',
  },

  redact: {
    toolbar: 'Redact',
    hint: 'Drag rectangles over the text to remove, then apply',
    barCount: '{count} region(s) marked',
    apply: 'Apply redaction',
    cancel: 'Cancel',
    confirmTitle: 'Apply redaction?',
    confirmBody:
      '{count} region(s) will be redacted. The text underneath is permanently deleted from the document — not covered up, deleted.',
    confirmWarningTitle: 'This cannot be undone',
    confirmWarning:
      'The underlying text is permanently removed. After saving, no PDF reader can select, copy, or recover it — not even this app. Undo only works before you save.',
    confirmRun: 'Delete text permanently',
    verifiedClean: 'Verified: 0 residual text under redacted regions ({count} object(s) permanently deleted)',
    verifiedResidual: 'Warning: {count} redacted region(s) still contain detectable text — inspect or flatten before sharing',
    dismiss: 'Dismiss verification banner',
    done: 'Redacted {count} text object(s)',
    crossed: '{count} object(s) extended past a region and were removed entirely.',
    residual: 'Warning: text may still remain in {count} region(s). Verify before sharing.',
  },

  flatten: {
    done: 'Flattened {fields} field(s) and {annotations} annotation(s) into the page.',
    linksKept: '{count} link(s) stayed clickable.',
    contentsLost:
      'Warning: {count} annotation(s) had no appearance to draw, so their content is gone. Acrobat behaves the same way.',
    signatureNote:
      'Warning: a digital signature was baked in. It still looks signed but no longer verifies, so re-sign before treating the file as signed.',
  },

  form: {
    title: 'Fill form',
    empty: 'This PDF has no fillable form fields.',
    loading: 'Reading fields…',
    apply: 'Apply',
    cancel: 'Cancel',
    done: 'Form updated',
    page: 'Page {n}',
  },

  crop: {
    title: 'Crop pages',
    scopeSelected: 'Applies to the {count} selected page(s). Other pages stay unchanged.',
    scopeAll: 'Applies to all {count} page(s).',
    top: 'Top',
    bottom: 'Bottom',
    left: 'Left',
    right: 'Right',
    result: 'Result {width} × {height} pt (from {from} pt)',
    tooMuch: 'The margins are wider than the page, so nothing would be left.',
    failed: 'Could not crop this document.',
    cancel: 'Cancel',
    run: 'Crop',
  },

  metadata: {
    title: 'Document properties',
    loading: 'Reading properties…',
    loadFailed: 'Could not read the document properties.',
    fieldTitle: 'Title',
    fieldAuthor: 'Author',
    fieldSubject: 'Subject',
    fieldKeywords: 'Keywords',
    keywordsHint: 'Separate with commas',
    failed: 'Could not save the properties.',
    cancel: 'Cancel',
    save: 'Save',
  },

  security: {
    title: 'Password protection',
    mode: 'Action',
    set: 'Set a password',
    remove: 'Remove password',
    password: 'Password',
    ownerPassword: 'Owner password (optional)',
    ownerHint: 'Leave blank to reuse the password above.',
    cancel: 'Cancel',
    run: 'Save copy',
    done: 'Saved {name}',
    needPassword: 'Enter a password',
    needDoc: 'Save this PDF to disk first',
  },

  password: {
    title: 'Password required',
    hint: 'This PDF is encrypted.',
    label: 'Password',
    open: 'Open',
    cancel: 'Cancel',
    wrong: 'Wrong password — try again.',
  },

  sign: {
    pick: 'Choose a stamp image',
    hint: 'Click on the page to place the stamp',
    done: 'Stamp placed',
    disclaimer: 'This is an image stamp only — not a cryptographic digital signature and carries no legal validity.',
    tooltip: 'Visual stamp only — no cryptographic digital signature.',
  },

  note: {
    title: 'Add a note',
    label: 'Note',
    placeholder: 'Type a note…',
    cancel: 'Cancel',
    run: 'Add',
    done: 'Note added',
  },

  stamp: {
    title: 'Page numbers & watermark',
    kind: 'Type',
    pageNumbers: 'Page numbers',
    watermark: 'Watermark',
    text: 'Watermark text',
    textPlaceholder: 'e.g. CONFIDENTIAL',
    fontSize: 'Font size',
    margin: 'Bottom margin',
    opacity: 'Opacity',
    cancel: 'Cancel',
    run: 'Apply',
    done: 'Applied to every page',
    needText: 'Enter some watermark text',
    scope: 'Applies to all {count} pages',
  },

  license: {
    title: 'License',
    loading: 'Checking…',
    trialLeft: 'Free trial — {days} day(s) left.',
    trialChip: 'Trial · {days}d',
    expiredChip: 'Not activated',
    expired:
      'Your trial has ended. Viewing and searching still work; saving and exporting need a license.',
    revokedNotice:
      'This licence has been revoked — usually after a refund or a payment dispute. Your licence status has been reset. Activate again below to continue, or write to hello@rocktier.com if you believe this is a mistake.',
    licensed: 'Licensed. Thank you.',
    licensedFamily: 'Licensed — family bundle. Every Rocktier app is unlocked.',
    licensedNote: 'This copy is activated. No further checks, and no network access.',
    storeNote:
      'This copy came from the Microsoft Store, so the Store handles the license for it.',
    masNote:
      'This copy came from the App Store. One-time purchase, no subscription; every Mac signed in with your Apple account unlocks saving and exporting.',
    restore: 'Restore purchase',
    purchasing: 'Opening the App Store…',
    purchasePending:
      'Waiting for approval. Reopen this window after it is approved to unlock automatically.',
    purchaseFailed:
      'The purchase did not complete. Please try again, or use “Restore purchase”.',
    notConfigured:
      'This build cannot activate a code yet — it carries no verification key. Please write to hello@rocktier.com.',
    codeLabel: 'Activation code',
    codePlaceholder: 'RKT-…',
    activate: 'Activate',
    activating: 'Activating…',
    buy: 'Buy — $9.99',
    bundleNote: 'Own all 9 Rocktier tools forever for $29.99 (one-time)',
    close: 'Close',
    invalid: 'That code was not accepted. Check it for a typo — the code is not case-sensitive.',
    wrongProduct:
      'That code belongs to a different Rocktier app. Each app has its own code — or the family bundle, which unlocks all of them.',
    refunded:
      'That code was refunded, so it no longer unlocks anything. If this is a mistake, write to hello@rocktier.com with your order number.',
    offline:
      'Could not reach rocktier.com. Activating needs one connection; after that the app stays offline.',
    deviceLimit:
      'This code has reached its device limit. Deactivate a device at rocktier.com/license, then try again.',
    whereToFind:
      'Your code was shown on the page right after payment, and is in the purchase email too.',
    privacyNote:
      'Activating sends the code to rocktier.com once and stores the signed reply locally. Nothing else is sent.',
  },
  update: {
    check: 'Check for updates',
    checking: 'Checking…',
    upToDate: "You're up to date",
    available: 'Version {v} is available',
    failed: "Couldn't check for updates",
    lastChecked: 'Last checked {date}',
    never: 'Never',
    download: 'Get {v}',
    privacyNote: 'Only checks when you click — the app never checks on its own',
    close: 'Close',
    openReleases: 'Open releases',
    openReleasesHint: 'You can also open the releases page directly.',
  },
  markdown: {
    title: 'Export as Markdown',
    converting: 'Reading text and inferring structure…',
    close: 'Close',
    save: 'Save as .md',
    saving: 'Saving…',
    saveFailed: 'Could not write the Markdown file.',
    emptyDocument:
      'No text could be extracted from this document. It is most likely a scan — OCR is the next step for these.',
    preview: 'Markdown preview',
    stats:
      '{pages} pages · {headings} headings · {paragraphs} paragraphs · {lists} list items · body text about {bodySize}pt',
    tag: { scanned: 'Scan', tables: 'Table', error: 'Error' },
    emptyDocumentWarning:
      'No selectable text anywhere in this document. This is almost certainly a scan, so nothing could be converted. Open it in Rocktier OCR first, then export from there.',
    scannedPages:
      'No selectable text on page(s) {pages}. Scanned pages need OCR; they were skipped.',
    tablesKept:
      'Detected {regions} table-like area(s). Version 1 keeps them as plain text — column alignment is not reconstructed.',
    columnSplitTables:
      'Detected {regions} table-like area(s) and re-ordered the page into columns — table rows may have been split. Please review this page manually.',
  },

  compress: {
    title: 'Compress PDF',
    mode: 'Size / quality',
    profiles: {
      web: { label: 'Smallest (web)', desc: 'Lowest quality. For sending by mail or embedding in a web page.' },
      balanced: { label: 'Balanced', desc: 'Good quality at a much smaller size. The default.' },
      archive: { label: 'Highest quality (archive)', desc: 'Keeps more detail. Use when the document may be printed.' },
    },
    output: 'Save as',
    choose: 'Choose output…',
    noDestination: 'No destination chosen yet.',
    needOutput: 'Choose where to save the compressed copy first.',
    cancel: 'Cancel',
    run: 'Compress',
    busy: 'Compressing…',
    stages: {
      optimize: 'Optimising the document structure…',
      images: 'Re-encoding images…',
      write: 'Writing the new file…',
    },
    failed: 'Compression failed. The original file was not modified.',
    note: 'Writes a new file. Your original is never modified, and the text layer stays exactly as it was.',
  },

  share: {
    failed: 'Could not open the share menu',
  },

  toast: {
    saved: 'Saved to {name}',
    compressed: 'Compressed to {name}',
    deleted: 'Deleted {count} page(s)',
    rotated: 'Rotated {count} page(s)',
    moved: 'Page moved',
    opened: 'Opened {name}',
    revealed: 'Revealed in file manager',
    copied: 'Copied to clipboard',
    noText: 'No text on the selected pages',
    exported: 'Exported {count} image(s)',
    // 批量操作的结果行（R3）：多文件进、单文件出，或一页进、多文件出，
    // 都必须说清数量 —— 对话框一关，屏幕上没有别的证据。
    merged: 'Merged {count} file(s) into {name}',
    splitDone: 'Split into {count} file(s)',
    longImage: 'Long image saved — {name}',
    imagePdf: 'Image-only PDF saved — {name}',
    imagesPdf: 'Created {name}',
    imagesExtracted: 'Extracted {count} image(s)',
    imagesExtractedPartial: 'Extracted {count} image(s), {skipped} unsupported',
    imagesNone: 'No embedded images on the selected pages',
    // 破折号而不是冒号：见 dsignReady 上面对 family-check 取键正则的说明。
    signed: 'Signed — {name}',
    // 值里不出现 ASCII 冒号（family-check 的取键正则会把「某词 + 半角冒号」读成一个
    // 新键，报「仅 en 有」）。见本文件 dsignReady 上方同一条说明。
    stillOpening: 'Still opening after {sec}s. If it never finishes, copy the path below to check — {path}',
    // 破折号而不是半角冒号，理由同上（family-check 取键正则）
    noDocExport: 'Open a PDF first — export needs a document',
    noDocFind: 'Open a PDF first — Find needs a document',
    dismiss: 'Dismiss',
  },

  error: {
    /* 由 services/errorText.ts 把 Rust 侧的英文错误原文映射到这里。
       2026-10-15 删掉了 7 个自 0.x 起就没有任何调用点的键（openFailed /
       saveFailed / renderFailed / noDoc / pdfiumMissing / passwordProtected /
       invalidRange）：自引入 errorText.ts 之后错误统一走「Rust 英文原文 →
       localizeError」，它们从未接进那条链路，留着只会让后来者以为有映射。 */
    noPages: 'This PDF has no pages.',
    noPagesSelected: 'Select at least one page first.',
    cannotDeleteAll: 'A PDF must keep at least one page.',
    nothingToUndo: 'Nothing to undo.',
    nothingToRedo: 'Nothing to redo.',
    pageOutOfRange: 'That page is out of range.',
    noDestination: 'No destination chosen.',
    noteEmpty: 'The note text is empty.',
    passwordEmpty: 'The password must not be empty.',
    alreadyEncrypted: 'This PDF is already encrypted.',
    pickOneImage: 'Pick at least one image.',
    pickTwoPdfs: 'Pick at least two PDFs to merge.',
    selectionTooSmall: 'That selection is too small.',
    redactTooSmall: 'That redaction area is too small.',
    noRedactRegions: 'Draw at least one area to redact.',
    nothingToFlatten: 'This PDF has no form fields or annotations to flatten.',
    notAPdf: 'That file is not a PDF.',
    truncatedPdf: 'That PDF looks truncated or damaged.',
    /* 数字签名链路（services/errorText.ts 的 SIGN_* 前缀分支与 SIGN_ENGINE_MISSING）。
       CERT_EXPIRED_CONFIRM 不在这里：那是 `码|证书|日期` 三段数据，界面自己解析，
       本地化掉反而会断掉过期证书的确认流。 */
    signEngineMissing: 'The signing engine is missing from this build.',
    signedReadOnly: 'This file is signed and read-only. Save an editable copy first.',
    signDirty: 'Save the document before signing.',
    signOutputIsInput: 'Signing never overwrites the original file. Choose a new output path.',
    signPageOutOfRange: 'That page does not exist.',
    signKeyMissing: 'The private key for this certificate is missing. Re-import the certificate.',
    signEngineTimeout: 'The signing engine did not respond in time. The original file is unchanged.',
    signEngineError: 'The signing engine reported an error. The file is unchanged.',
  },

  privacy: {
    badge: 'Offline',
    tooltip: 'This app makes zero network requests.',
  },

  viewer: {
    label: 'Document pages',
    spread: 'Two-page spread',
    single: 'Single-page view',
  },

  draft: {
    title: 'Unsaved local draft found',
    body: 'This document has a local draft from {time} with {annotations} annotation(s) and {redactions} pending redaction region(s). Restore it, or discard it — the PDF saved on disk stays untouched either way.',
    restore: 'Restore draft',
    discard: 'Discard draft',
    restored: 'Draft restored: {annotations} annotation(s), {redactions} pending redaction region(s). Review it, then save when ready.',
    discarded: 'Local draft discarded. The saved PDF was not changed.',
    restoreFailed: 'Could not restore the draft: {reason}',
  },

  dialog: {
    unsaved: {
      title: 'Unsaved changes',
      body: '"{name}" has changes that are not saved yet. Save them before continuing?',
      save: 'Save',
      discard: "Don't save",
      cancel: 'Cancel',
    },
  },

  dsign: {
    title: 'Digital signature',
    close: 'Close',
    cancel: 'Cancel',
    tab: { certs: 'Certificates', sign: 'Sign', verify: 'Verify' },
    engineMissing: 'The signing engine is missing from this build. Reinstall Rocktier PDF.',
    cert: {
      heading: 'Signing certificates',
      intro:
        'Certificates stay on this device. Private keys live in secure system storage: the Keychain on macOS, Credential Manager on Windows.',
      namePlaceholder: 'Certificate name',
      generate: 'Create self-signed',
      importKey: 'Private key (.pem / .p12 / .pfx)',
      importCert: 'Certificate (optional)',
      password: 'Password',
      preview: 'Check files',
      import: 'Import',
      setDefault: 'Use by default',
      default: 'Default',
      expired: 'Expired',
      allowExpired: 'Use anyway',
      delete: 'Delete',
      deleteConfirm: 'Delete certificate "{name}"? Signatures already made with it stay valid, but you will not be able to sign with it again.',
      empty: 'No certificates yet. Create a self-signed one, or import your own.',
      issuer: 'Issuer',
      validUntil: 'Valid until',
      chain: 'Chain',
      error: {
        passwordRequired: 'This private key is password-protected. Enter the password.',
        passwordWrong: 'Wrong password. Try again.',
        keyMismatch: 'This private key does not match the certificate.',
      },
    },
    sign: {
      cert: 'Certificate',
      signer: 'Signer name',
      page: 'Signature position',
      place: 'Choose position on page',
      replacePlacement: 'Choose another position',
      placementHint: 'Click the page to place the signature.',
      placed: 'Position set: page {page}',
      output: 'Output file',
      appearance: 'Appearance image (optional)',
      pickImage: 'Choose image…',
      noImage: 'None — the signature stays invisible but valid',
      submit: 'Sign',
      dirty: 'Save your changes first — a signature must match the saved file byte for byte.',
      saveFirst: 'Save now',
      note: 'Signing creates a new file and opens it read-only.',
      needPlacement: 'Choose a position on the page first.',
      needCert: 'Select a certificate first.',
      expiredConfirm: 'This certificate expired on {date}. Sign anyway?',
    },
    verify: {
      run: 'Check signatures',
      running: 'Checking…',
      signer: 'Signer',
      time: 'Signed at',
      statusLabel: 'Status',
      trusted: 'Trusted issuer',
      yes: 'Yes',
      no: 'No',
      validNote: 'Every signature is valid and the document is unchanged since signing.',
      untrustedNote:
        'The signature is cryptographically valid, but the certificate is not issued by a trusted authority (self-signed or private CA).',
      invalidNote:
        'At least one signature failed verification. This usually means the document changed after it was signed.',
      noneNote: 'This file contains no digital signatures.',
      status: { valid: 'Valid', invalid: 'Invalid', untrusted: 'Valid, untrusted' },
    },
  },

  /* 已签名文档的状态栏徽标与出路。文案属于「只读的结论」，规则本身在后端
     （ensure_editable / SIGNED_READ_ONLY），界面只显示、不重述。
     英文值里刻意用破折号而不是「冒号紧跟花括号占位符」：family-check 对 PDF 用
     整文件正则取键（注释也扫），那种写法会被读成一个只在 en 出现的键，
     en↔zh 对账直接 FAIL。 */
  dsignReady: {
    signed: 'Signed · read-only',
    saveCopy: 'Save editable copy',
    copyDone: 'Saved an editable copy without the signature — {name}',
  },
};

export type Strings = typeof en;

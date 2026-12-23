/**
 * DATA: the program builds a client accepts, per set. A later upgrade changes THIS file only.
 * `release`: what devnet ran on 2026-12-23 (read back from the chain). `track`: upstream main 7450da7e, Core minus the sibling-gain credit (#342).
 * (`push_feed` is not deployed in `release`.)
 */
export const PROGRAM_SETS = {
  release: {
    percolator: { len: 114000, sha256: "19499573dcb5d06a0afaf599acbd2cb8b6f9d45f40eefd24b3db7dc9c99d1568" },
    oracle_adapter: { len: 25152, sha256: "2b4c1e5a6cffe48634e00213b1ff4a4a5c15350a540b7c4b0dc0b957beba4182" },
    reward_module: { len: 38280, sha256: "90d26feb8c8fe1aa06a8996db790700d1595ae8a6e2c246ae9ca5804d4bfc097" },
    insurance_module: { len: 28056, sha256: "6602dad35552568a7d97a3d61a654cad4724868d32cfb650bab12ac0fd111164" },
    oracle_amm_matcher: { len: 35472, sha256: "763e3465f58fa70bfe94f40ab688420fdfd240a9e89bbb52ea3fa634757990bc" },
    percolator_vault: { len: 63288, sha256: "593c60c71659f3d562efa83f6765a81bb02de784a616705c823cc99bdb4d1066" },
    beta_gate: { len: 15664, sha256: "5ea86b11c0533ddaefecbbbb07cbca5ac3541a5c2d906a76b47a1ad710fba8a2" },
    buffer_tranche: { len: 65816, sha256: "b12eb1bc82e6719a399d816377129bfe167161587129aeeb8b99d8747ceb5602" },
    earn_tranche: { len: 89032, sha256: "1798d50e2f7fdc44e374a7850db3bb46120ccf05647e77070cd0c93ccd16bf8f" },
    feed_relay: { len: 52848, sha256: "a9397645897d08c04ce50010b95a1ef478d81f06638950e3503d46239148d462" },
    launcher: { len: 76048, sha256: "c037740537d0181c89e12655018de20a57f59b0a48c380885c9c5911006255a5" },
    long_tail_vault: { len: 50008, sha256: "ad3be625f013891b5a0b7148428f931da845c7143f1ec20082cfd71990eab790" },
    position_custody: { len: 56952, sha256: "df831cf62c188196f151625285c703ae3e6f569bd102ee50ca2ba0e9a222ba01" },
    risk_controller: { len: 97816, sha256: "54f02ed6ec83bae184a510e22efe091d3c16a0c7ef89066a6d2e94958339312f" },
  },
  track: {
    percolator: { len: 134688, sha256: "41ffc0b7bd73ed50d3fc9e6e409c050a6f9741c4065bbeeaa378592ed393f56a" },
    oracle_adapter: { len: 25216, sha256: "c86e8108f329b395f124828ca8a4887acbfb5085268b4c1a89dbef6a3eb256e9" },
    reward_module: { len: 38136, sha256: "cc861695513c5fe6db1a8be2cd844d9c61c6bb6108f7b8d6e084f3f02080bb16" },
    insurance_module: { len: 32464, sha256: "da656a1c37731cb10324aaf9ec57f46e4b375f66c96f60e2ddf6b5a65bafec38" },
    oracle_amm_matcher: { len: 35928, sha256: "767549734d3f9ecfc237cc0936a9c65d2fc69ec99903e1e779cf34cc4e068636" },
    percolator_vault: { len: 74480, sha256: "f0e07408e7b7145f8bf0cee6b6ea0fb8cde92b606cc0d27bfe193cf080fc85a9" },
    beta_gate: { len: 15664, sha256: "5ea86b11c0533ddaefecbbbb07cbca5ac3541a5c2d906a76b47a1ad710fba8a2" },
    buffer_tranche: { len: 65744, sha256: "20d943cb0ae2bd6f830fdbf05ed25a1df1d24f8b4f776014a0aa9c2234919a58" },
    earn_tranche: { len: 88952, sha256: "3224ce464bf871348a1d5586fc0065596118712c6838d23b76e00cd51824f680" },
    feed_relay: { len: 52768, sha256: "de405f612a6289f8cbf04708e50277a48784d4407e2d69609d5bf8ea14f5a25a" },
    launcher: { len: 75968, sha256: "54dc2c1758ae0cd185bc79b738fa3b83b5990d5a40b4363a9816d85528bba3db" },
    long_tail_vault: { len: 51000, sha256: "1121e1ba52e5aaef6b2867f8faed4c0d23487d44f0d81d30c4db4c173ccdd426" },
    position_custody: { len: 56872, sha256: "807a3a04b8aac30bc5eb15eaec9b96a6498482c0aa14aa8373301b727411ffb5" },
    push_feed: { len: 48536, sha256: "0dff700fcac870c62403f3ec684cdc33cb249c7f55b1e9ff18b47acc6585bb33" },
    risk_controller: { len: 101272, sha256: "8fdb0a2378c2c46f31ff233725cdcb6f0798f862c85a2dcaee6e5c6835914cd0" },
  },
} as const;

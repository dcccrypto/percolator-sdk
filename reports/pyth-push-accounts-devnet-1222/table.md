Samples: #1 00:39:01Z slot 536046701, #2 00:45:02Z slot 536048207, #3 00:51:03Z slot 536049707, #4 00:57:04Z slot 536051209, #5 01:03:31Z slot 536052707, #6 01:09:01Z slot 536054209

| symbol | id src | feed id | SDK derivePythPriceUpdateAccount | exists | push-oracle PDA (pythWSns…) | exists / owner | feed id match | age s at samples 1..N | updated? | price | expo | conf bps | decode (parsePythPriceUpdateV2, no age/conf filter) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| SOL | sdk | `ef0d8b6f…80b56d` | `2XwzUW75…` | **no** | `7UVimffx…` | yes / rec5EK… | true | 28 / 29 / 29 / 26 / -3 / 18 | yes (6 distinct) | 59.0603 | -8 | 6.79 | OK priceE12=59060289170000 |
| BTC | sdk | `e62df6c8…415b43` | `3yoZTBb3…` | **no** | `4cSM2e6r…` | yes / rec5EK… | true | 28 / 29 / 29 / 28 / -3 / 21 | yes (6 distinct) | 47294.9 | -8 | 7.44 | OK priceE12=47294882116620000 |
| ETH | sdk | `ff61491a…fd0ace` | `GYwausC3…` | **no** | `42amVS4K…` | yes / rec5EK… | true | 28 / 29 / 29 / 28 / 27 / 21 | yes (6 distinct) | 1521.76 | -8 | 8.68 | OK priceE12=1521761755160000 |
| USDC | sdk | `eaa020c6…e9c94a` | `4kHU5wws…` | **no** | `Dpw1EAVr…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 0.999778 | -8 | 1.24 | OK priceE12=999777680000 |
| USDT | sdk | `2b89b9dc…e2e53b` | `EUY4dVYR…` | **no** | `HT2PLQBc…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 0.998752 | -8 | 1.98 | OK priceE12=998751510000 |
| BONK | sdk | `72b02121…314419` | `7uZo1XwV…` | **no** | `DBE3N8uN…` | yes / rec5EK… | true | 3066184 / 3066544 / 3066904 / 3067264 / 3067623 / 3067983 | NO | 0.00000238330 | -10 | 7.13 | OK priceE12=2383300 |
| JTO | sdk | `b43660a5…947cc2` | `8ANqparU…` | **no** | `7ajR2zA4…` | yes / rec5EK… | true | 7630062 / 7630422 / 7630782 / 7631142 / 7631501 / 7631861 | NO | 0.542322 | -8 | 1.85 | OK priceE12=542321950000 |
| JUP | sdk | `0a0408d6…830996` | `3YGUd7Qy…` | **no** | `7dbob1ps…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 0.195001 | -8 | 9.32 | OK priceE12=195001100000 |
| PYTH | sdk | `0bbf28e9…9579ff` | `3wUowaxB…` | **no** | `8vjchtMu…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 0.0412167 | -8 | 9.29 | OK priceE12=41216670000 |
| RAY | sdk | `91568bae…a1eab0` | `Dq1mHuUJ…` | **no** | `5cQU5ENE…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| RAY | hermes | `91568baa…e7987a` | `E7RHwKFF…` | **no** | `Hhipna3E…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 1.21879 | -8 | 3.77 | OK priceE12=1218787320000 |
| ORCA | sdk | `37505261…d51b95` | `AqffSt3M…` | **no** | `3vMHT6g2…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| ORCA | hermes | `37505261…0da74c` | `Gvz6yyXr…` | **no** | `4CBshVeN…` | yes / rec5EK… | true | 7629994 / 7630354 / 7630714 / 7631074 / 7631433 / 7631793 | NO | 1.64126 | -8 | 2.42 | OK priceE12=1641258630000 |
| MNGO | sdk | `f9abf5eb…b81f90` | `5qWFiEc8…` | **no** | `4PrBY2wx…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| MSOL | sdk | `c2289a6a…9ff2a4` | `Df8B5AU7…` | **no** | `5CKzb9j4…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 84.5865 | -8 | 30.98 | OK priceE12=84586456690000 |
| JITOSOL | sdk | `67be9f51…019ffb` | `6sXqN5cW…` | **no** | `AxaxyeDT…` | yes / rec5EK… | true | 3558 / 313 / 673 / 1033 / 1392 / 1752 | yes (2 distinct) | 78.2255 | -8 | 8.24 | OK priceE12=78225488250000 |
| WIF | sdk | `4ca4beec…5c4b03` | `AyXVouAz…` | **no** | `G4UXrwnn…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| WIF | hermes | `4ca4beec…cc61fc` | `GB32Fc58…` | **no** | `6B23K3tk…` | yes / rec5EK… | true | 3066184 / 3066544 / 3066904 / 3067264 / 3067623 / 3067983 | NO | 0.135011 | -8 | 3.69 | OK priceE12=135011470000 |
| RENDER | sdk | `3573eb14…42d7c6` | `2qWSxQsA…` | **no** | `DWVH769Y…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| RENDER | hermes | `3d4a2bd9…49e35d` | `XUqtamQm…` | **no** | `HAm5DZhr…` | yes / rec5EK… | true | 3376704 / 3377064 / 3377424 / 3377784 / 3378143 / 3378503 | NO | 1.51791 | -8 | 3.74 | OK priceE12=1517906260000 |
| W | sdk | `eff74464…059389` | `BfRgkL2T…` | **no** | `BEMsCSQE…` | yes / rec5EK… | true | 25922382 / 25922742 / 25923102 / 25923462 / 25923821 / 25924181 | NO | 0.0198337 | -8 | 22.5 | OK priceE12=19833690000 |
| TNSR | sdk | `05ecd459…813f3b` | `6Q63Dde6…` | **no** | `A6GsCGcC…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| TNSR | hermes | `05ecd459…659e05` | `zqGrsSmK…` | **no** | `9TSGDwcP…` | yes / rec5EK… | true | 26561160 / 26561520 / 26561880 / 26562240 / 26562599 / 26562959 | NO | 0.0523376 | -8 | 23.64 | OK priceE12=52337550000 |
| HNT | sdk | `649fdd7e…339756` | `4oPEmo5X…` | **no** | `4DdmDsws…` | yes / rec5EK… | true | 19169779 / 19170139 / 19170499 / 19170859 / 19171218 / 19171578 | NO | 0.889750 | -8 | 19.91 | OK priceE12=889750000000 |
| MOBILE | sdk | `ff4c5336…36bff0` | `2Kb9CvbX…` | **no** | `3bQ8Uwj5…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |
| IOT | sdk | `8bdd20f0…b8c1ef` | `EXXkiLfR…` | **no** | `EAwiwZBe…` | **no** | — | — / — / — / — / — / — | — | — | — | — | account missing |

SOL/USD spot-gate constant PYTH_SOL_USD_PUSH_FEED_V22 (v22-spot-gate.ts:32):
- #1: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE exists=true owner=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ feedIdMatch=true age=28s (limit 60s: within) price=59.4272805 conf=5.54 bps
- #2: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE exists=true owner=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ feedIdMatch=true age=29s (limit 60s: within) price=59.6402183 conf=6.69 bps
- #3: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE exists=true owner=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ feedIdMatch=true age=29s (limit 60s: within) price=59.4447072 conf=5.97 bps
- #4: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE exists=true owner=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ feedIdMatch=true age=26s (limit 60s: within) price=59.237385 conf=5.56 bps
- #5: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE exists=true owner=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ feedIdMatch=true age=-3s (limit 60s: within) price=59.29870812 conf=5.33 bps
- #6: 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE exists=true owner=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ feedIdMatch=true age=18s (limit 60s: within) price=59.060289170000004 conf=6.79 bps
- SDK derivePythPriceUpdateAccount(SOL) = 2XwzUW7588XpaYmGwmKird7hzUyhSkghtBB2YtTQ2fa6 -> NOT EQUAL to constant; derivePythPushOraclePDA(SOL) = 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE -> EQUAL

# FC-ABI-06 measurements

Each timing cell gives nearest-rank p50 / p95. The two right columns summarize within-round differences from ordinary lookup. Positive values mean slower. Each window contains 102 fresh pairs per arm. All placements agreed. The cost runs recorded no timeouts, transport errors or failed host operations.

## Installed readers

Elapsed milliseconds from the Compute driver through the complete response, including service routing. All three select the required cap. Each comparison uses one key across independent services. The three windows are consecutive. One DEN denial lookup returned a miss cancellation marker and is excluded from the paired denial row. No value was delivered.

| POP and phase | Pairs | Ordinary | Inspect | Refresh | Δ inspect | Δ refresh |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| DEN hit 1 | 102 | 5 / 94 | 6 / 68 | 6 / 75 | 1 / 61 | 1 / 71 |
| DEN hit 2 | 102 | 4 / 8 | 5 / 9 | 5 / 9 | 1 / 5 | 1 / 5 |
| DEN hit 3 | 102 | 4 / 7 | 5 / 8 | 5 / 8 | 1 / 4 | 1 / 5 |
| DEN seed | 306 | 6 / 36 | 6 / 62 | 6 / 65 | 0 / 11 | 1 / 32 |
| DEN hit | 306 | 4 / 11 | 5 / 12 | 5 / 14 | 1 / 7 | 1 / 7 |
| DEN deny | 305 | 4 / 11 | 5 / 10 | 5 / 11 | 1 / 5 | 1 / 7 |
| DEN change | 306 | 4 / 16 | 5 / 10 | 5 / 10 | 0 / 5 | 1 / 5 |
| IAD hit 1 | 102 | 9 / 175 | 8 / 155 | 9 / 95 | 0 / 123 | 0 / 76 |
| IAD hit 2 | 102 | 6 / 71 | 6 / 93 | 7 / 70 | 0 / 84 | 0 / 61 |
| IAD hit 3 | 102 | 7 / 29 | 8 / 72 | 7 / 30 | 1 / 60 | 0 / 23 |
| IAD seed | 306 | 13 / 188 | 12 / 188 | 12 / 175 | 0 / 112 | 0 / 130 |
| IAD hit | 306 | 7 / 163 | 7 / 136 | 7 / 81 | 0 / 112 | 0 / 67 |
| IAD deny | 306 | 7 / 157 | 6 / 159 | 6 / 93 | 0 / 86 | 0 / 70 |
| IAD change | 306 | 6 / 82 | 7 / 136 | 6 / 70 | 0 / 100 | 0 / 64 |

## Diagnostic transactions

Elapsed microseconds, including lookup and settlement. The stale owner interval includes the overlapping follower. The missing case masks getter results after real calls. Initial stale seeds and verification reads are outside these comparisons. Counts vary because a non-owner cannot stand in for an owner. All matched participants had the required state.

Each resource column uses ordinary / inspection / refresh order. CPU is the sum of differences of the host's integer millisecond counter. Individual values can round to zero. Getter totals cover the five inspection getters only. Body bytes are successful cache writes. An unchanged refresh replaces one potential full-value fetch under the fixture's revision contract. No remote origin time is imputed.

### DEN · 150 ms

98 refreshes verified across all attempts. 25 first stale lookups lacked ownership. 7 immediate reads after replacement still observed stale state and bypassed.

| Phase | Pairs | Ordinary | Inspect | Refresh | Δ inspect | Δ refresh |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stale | 79 | 2826 / 5018 | 2806 / 5008 | 3125 / 5509 | 31 / 2225 | 210 / 2158 |
| follower | 79 | 367 / 897 | 377 / 924 | 440 / 892 | 3 / 352 | 28 / 639 |
| missing | 79 | 442 / 1083 | 476 / 1488 | 631 / 1386 | 41 / 792 | 96 / 748 |
| deny | 96 | 1583 / 2903 | 1543 / 2793 | 1517 / 3410 | 13 / 1477 | 26 / 1267 |
| cold | 104 | 1847 / 3243 | 1670 / 3261 | 1729 / 3607 | -116 / 1162 | -41 / 1540 |
| fresh | 104 | 645 / 1515 | 624 / 1292 | 684 / 1615 | -20 / 552 | 42 / 728 |
| change | 68 | 1518 / 3242 | 1469 / 3040 | 1461 / 2801 | -27 / 1062 | 29 / 1147 |

| Phase | CPU ms | Getters | Bytes written | Inserts | Updates |
| --- | ---: | ---: | ---: | ---: | ---: |
| stale | 56 / 55 / 54 | 0 / 395 / 395 | 632 / 632 / 0 | 79 / 79 / 0 | 0 / 0 / 79 |
| follower | 16 / 22 / 16 | 0 / 395 / 395 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| missing | 22 / 26 / 26 | 0 / 395 / 395 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| deny | 39 / 43 / 44 | 0 / 480 / 480 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| cold | 22 / 34 / 37 | 0 / 0 / 0 | 832 / 832 / 832 | 104 / 104 / 104 | 0 / 0 / 0 |
| fresh | 36 / 35 / 30 | 0 / 520 / 520 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| change | 28 / 20 / 26 | 0 / 340 / 340 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

### DEN · 1000 ms

94 refreshes verified across all attempts. 30 first stale lookups lacked ownership. 9 immediate reads after replacement still observed stale state and bypassed.

| Phase | Pairs | Ordinary | Inspect | Refresh | Δ inspect | Δ refresh |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stale | 78 | 2951 / 4569 | 2788 / 5297 | 3432 / 5582 | 44 / 2714 | 497 / 2785 |
| follower | 78 | 348 / 736 | 395 / 944 | 454 / 1232 | 21 / 488 | 91 / 616 |
| missing | 78 | 518 / 1355 | 535 / 1133 | 637 / 1835 | -22 / 480 | 106 / 1400 |
| deny | 93 | 1640 / 3455 | 1589 / 2839 | 1750 / 3170 | -66 / 1450 | 28 / 1424 |
| cold | 104 | 1872 / 3777 | 1784 / 3556 | 1942 / 3712 | -12 / 1379 | -22 / 1629 |
| fresh | 104 | 649 / 1397 | 711 / 1533 | 742 / 1812 | 37 / 822 | 83 / 1095 |
| change | 69 | 1484 / 2745 | 1630 / 3058 | 1610 / 3592 | 121 / 1589 | 124 / 1965 |

| Phase | CPU ms | Getters | Bytes written | Inserts | Updates |
| --- | ---: | ---: | ---: | ---: | ---: |
| stale | 52 / 61 / 63 | 0 / 390 / 390 | 624 / 624 / 0 | 78 / 78 / 0 | 0 / 0 / 78 |
| follower | 16 / 15 / 16 | 0 / 390 / 390 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| missing | 16 / 18 / 20 | 0 / 390 / 390 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| deny | 42 / 40 / 43 | 0 / 465 / 465 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| cold | 35 / 25 / 40 | 0 / 0 / 0 | 832 / 832 / 832 | 104 / 104 / 104 | 0 / 0 / 0 |
| fresh | 34 / 38 / 27 | 0 / 520 / 520 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| change | 21 / 30 / 26 | 0 / 345 / 345 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

### IAD · 150 ms

91 refreshes verified across all attempts. 42 first stale lookups lacked ownership. 10 immediate reads after replacement still observed stale state and bypassed.

| Phase | Pairs | Ordinary | Inspect | Refresh | Δ inspect | Δ refresh |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stale | 68 | 4130 / 11291 | 4283 / 8836 | 4736 / 10248 | 134 / 3815 | 305 / 4230 |
| follower | 68 | 470 / 3545 | 503 / 1668 | 512 / 2726 | -3 / 1239 | 24 / 1439 |
| missing | 68 | 740 / 2407 | 755 / 2805 | 877 / 3049 | 43 / 1546 | 44 / 1977 |
| deny | 92 | 2425 / 6154 | 2437 / 5732 | 2399 / 7856 | -33 / 1898 | 135 / 5208 |
| cold | 104 | 2794 / 5694 | 2793 / 6290 | 2724 / 7081 | -39 / 2292 | -2 / 3608 |
| fresh | 104 | 793 / 4070 | 939 / 2854 | 944 / 3303 | 130 / 2292 | 100 / 1735 |
| change | 55 | 2529 / 6765 | 2317 / 7058 | 2367 / 7609 | -176 / 3036 | -146 / 3465 |

| Phase | CPU ms | Getters | Bytes written | Inserts | Updates |
| --- | ---: | ---: | ---: | ---: | ---: |
| stale | 57 / 62 / 63 | 0 / 340 / 340 | 544 / 544 / 0 | 68 / 68 / 0 | 0 / 0 / 68 |
| follower | 21 / 14 / 15 | 0 / 340 / 340 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| missing | 20 / 24 / 33 | 0 / 340 / 340 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| deny | 45 / 49 / 48 | 0 / 460 / 460 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| cold | 35 / 35 / 41 | 0 / 0 / 0 | 832 / 832 / 832 | 104 / 104 / 104 | 0 / 0 / 0 |
| fresh | 30 / 37 / 32 | 0 / 520 / 520 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| change | 26 / 31 / 26 | 0 / 275 / 275 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

### IAD · 1000 ms

89 refreshes verified across all attempts. 36 first stale lookups lacked ownership. 5 immediate reads after replacement still observed stale state and bypassed.

| Phase | Pairs | Ordinary | Inspect | Refresh | Δ inspect | Δ refresh |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stale | 73 | 4147 / 10717 | 4137 / 16346 | 4391 / 13343 | 440 / 6648 | 142 / 6622 |
| follower | 73 | 493 / 2612 | 597 / 4769 | 568 / 1784 | 79 / 3555 | 27 / 1240 |
| missing | 73 | 742 / 2273 | 656 / 3456 | 893 / 5159 | -37 / 2131 | 183 / 4417 |
| cold | 104 | 2875 / 7228 | 2846 / 7678 | 2907 / 5837 | -29 / 5233 | -134 / 2836 |
| fresh | 104 | 989 / 3463 | 959 / 4616 | 923 / 3817 | 59 / 3756 | 32 / 2455 |
| deny | 95 | 2370 / 6415 | 2598 / 8028 | 2555 / 6939 | 99 / 5338 | 221 / 3000 |
| change | 50 | 2231 / 5503 | 2132 / 4331 | 2128 / 4220 | 136 / 2548 | -85 / 1275 |

| Phase | CPU ms | Getters | Bytes written | Inserts | Updates |
| --- | ---: | ---: | ---: | ---: | ---: |
| stale | 65 / 72 / 71 | 0 / 365 / 365 | 584 / 584 / 0 | 73 / 73 / 0 | 0 / 0 / 73 |
| follower | 18 / 20 / 19 | 0 / 365 / 365 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| missing | 21 / 26 / 33 | 0 / 365 / 365 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| cold | 39 / 31 / 28 | 0 / 0 / 0 | 832 / 832 / 832 | 104 / 104 / 104 | 0 / 0 / 0 |
| fresh | 42 / 42 / 47 | 0 / 520 / 520 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| deny | 37 / 46 / 48 | 0 / 475 / 475 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| change | 20 / 25 / 25 | 0 / 250 / 250 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

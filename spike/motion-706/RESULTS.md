# #706 motion prototypes: results

Throwaway: the decision's evidence, not code to merge. Videos and contact sheets are in the owner's scratchpad (listed in the PR).

## Timelines (8 s spot, exit from 7.7 s)

**A Swing**, the first report (motion-research.md, 4.4) on the owner's beats. C-store: 0.00 light comes up 1000 ms, then drifts to 1.04 over the play | 0.20, 0.40, 0.50 bottles arc in (X quart-out 1000 ms, Y lively spring 1229 ms, upright; an accelerating stagger) | 0.95 promo, 1.08 product slide 8vmin from the left, 800 ms | 1.20 detail rises 650 ms | 1.95 price lands on the pop spring (looks done about 2.5) | 2.45 badge grows on the pop spring | 2.95 legal 450 ms | in by about 3.4 s. Announcement: 0.10 photo arcs in from the lower right | 0.85 headline slides 800 | 1.15 body 650 | 1.40, 1.50, 1.55 facts | 1.95 pill (pop) | 2.30 QR, 2.45 signature.

**B Stage**, the motion-graphics report (motion-graphics-trends.md) on a 500 ms beat. C-store: 0.00 light comes up, then still | 0.10, 0.35, 0.48 bottles rise level from below, quart-out 1000 ms | 1.00, 1.125, 1.25 each line rises from behind its own edge at full opacity (mask reveal, quint-out 700 ms) | one empty beat | 2.00 price stamps down from 1.35 (702 ms to settle), 2.10 a rule draws under it | 2.50 badge (pop) | 3.00 legal | exit as one gesture: the lines drop behind their edges at D − 0.36 s, the rest fades 60 ms later. Announcement: 0.10 photo rises | 1.00 headline mask reveal | 1.25 body | 1.40, 1.55, 1.62 facts | 2.00 pill stamp | 2.25 QR, 2.40 signature.

**C Weighty**, the signage report (signage-motion-research.md, R2 to R4). C-store: 0.15, 0.25, 0.35 bottles slide in level from their own sides on the settle spring | 0.35, 0.45 promo and product rise 2.5vmin, 500 ms | 0.70 price lands on the pop spring (looks done about 1.6) | 1.35 badge | 1.45 detail, 1.55 legal, 450 ms | no background drift; from 2.2 s the centre bottle floats 1vmin, 4 s a cycle. Announcement: 0.15 photo slides in level (settle) | 0.35 headline 500 | 0.50 body | 0.60 to 0.80 facts | 0.95 pill (pop) | 1.10 QR, 1.20 signature | in by about 1.7 s.

**Swing-rot** (C-store only, a control, not a candidate): Swing plus a 6 degree turn about each bottle's foot, settling upright on the same spring.

Where they follow or depart from the reports: Swing keeps the first report's ground drift (the signage report would drop it; the Pi says drop it, below) and its badge grow without a turn (the trends report: nothing rotates while it moves). Stage takes the trends report's mask reveal, stamp, follow-through rule, shaped staggers and one-gesture exit, but lands the price at 2.0 to 2.7 s, later than the signage report's 1.6 s. Weighty follows the signage report and the first report's springs.

How long a move looks: D's curve covers 62% of its distance in the first 10% of its time (90% by 36%); quint-out 40% (90% by 37%), quart-out 35% (90% by 44%). A 650 ms entrance on D's curve looks like about 150 ms of motion, so Swing and Stage put the bottles and photo on quart-out or a spring, which show the journey.

## Pi 4, 1080p 60 Hz

Method: `isolate_entrance.py` (device/pi/isolate.py plus an entrance column: the frames in each play's first 2 s, found where `__sf.played` rises), cut, each spot looped alone, 60 s measured after 10 s to settle, HTTP cache and origin storage cleared per spot, soak logger and supervisor stopped, this branch's player and content at `localhost:8090/m706/<orientation>/`. Two passes per spot in alternating order, about 7 plays and 840 entrance frames each. Nothing skipped, every spot played. Output read back 1920x1080 at 60 Hz after the run; Pi load average 1.4 to 1.9.

### Final round (3 candidates and the control)

```
# landscape cut, pass 1
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-d                                     0.78   0.65   6.94      -    400   2.74    400     817     7  400@play  prepares 172,170,171,169,177,177,188
cs-swing                                 0.42   0.00  16.13      -     50   0.00     17     840     7    prepares 206,222,238,217,229,233,211
cs-stage                                 0.17   0.03   6.33   0.00     33   0.00     17     840     7    prepares 184,181,181,185,208,191,185
cs-weighty                               0.36   0.00  15.29      -     50   0.00     17     840     7    prepares 194,223,205,202,199,204,211
cs-swing-rot                             0.42   0.00  15.79   0.00     50   0.00     17     840     7    prepares 219,215,236,236,234,202,216
an-d                                     0.42   0.00  10.20      -     67   0.00     17     840     7    prepares 328,343,341,361,341,339,342
an-swing                                 0.39   0.00   8.81      -     50   0.00     17     841     7    prepares 402,344,409,345,344,396,377
an-stage                                 0.44   0.00   9.36      -     67   0.00     17     840     7    prepares 406,380,410,426,396,397,407
an-weighty                               0.39   0.00   9.33      -     50   0.00     17     841     7    prepares 342,342,357,342,339,338,369
# landscape cut, pass 2
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
an-weighty                               0.42   0.00  10.20      -     67   0.00     17     840     7    prepares 342,341,340,322,339,339,355
an-stage                                 0.44   0.00   9.09      -     67   0.00     17     841     7    prepares 429,430,396,394,392,409,442
an-swing                                 0.47   0.00  10.37      -     67   0.00     17     842     7    prepares 396,400,342,341,424,406,370
an-d                                     0.36   0.00   8.67      -     50   0.00     17     840     7    prepares 360,343,342,359,358,339,341
cs-swing-rot                             0.28   0.00  10.20   0.00     50   0.00     17     840     7    prepares 220,229,255,236,224,218,226
cs-weighty                               0.31   0.00  11.70      -     50   0.00     17     840     7    prepares 222,214,210,219,231,222,222
cs-stage                                 0.06   0.00   2.56   0.00     33   0.00     17     841     7    prepares 183,190,194,188,179,177,189
cs-swing                                 0.47   0.17  11.58      -    100   0.00     17     842     7    prepares 222,200,235,223,233,250,215
cs-d                                     0.14   0.00   6.67   0.00     33   0.00     17     840     7    prepares 186,172,171,176,170,179,168
# landscape crossfade 500 ms, pass 1
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-d                                     0.56   0.18   5.95   3.81     33   0.69     33     868     8    prepares 174,181,177,185,187,169,168,165
cs-swing                                 0.78   0.12  15.74   2.92     50   0.46     33     861     8    prepares 220,216,216,220,239,215,221,215
cs-swing-rot                             0.72   0.21  14.02   1.69     50   0.81     33     862     8    prepares 217,202,237,224,214,214,231,235
# landscape crossfade 500 ms, pass 2
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-swing-rot                             0.78   0.15  15.38   2.92     50   0.58     33     863     8    prepares 232,230,215,209,205,200,215,228
cs-swing                                 0.94   0.12  17.14   4.86    133   0.46     33     864     8    prepares 222,247,215,219,213,206,207,211
cs-d                                     0.67   0.21  10.34   3.42     50   0.81     33     861     8    prepares 216,195,169,194,180,182,175,174
# portrait cut, pass 1
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-d                                     0.14   0.00   5.75      -     33   0.00     17     841     7    prepares 194,205,209,210,191,207,208
cs-swing                                 0.72   0.00  18.84   0.00     67   0.00     17     842     7    prepares 332,311,287,349,337,316,378
cs-swing-rot                             0.72   0.03  16.34      -     83   0.00     17     842     7    prepares 339,322,364,426,352,360,382
cs-stage                                 0.14   0.00   5.68      -     33   0.00     17     842     7    prepares 214,207,211,212,205,206,203
cs-weighty                               0.56   0.03  13.97   0.00     67   0.00     17     841     7    prepares 304,330,330,330,343,298,334
# portrait cut, pass 2
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-weighty                               0.53   0.00  13.87   0.00     67   0.00     17     840     7    prepares 319,353,313,326,327,303,306
cs-stage                                 0.14   0.03   4.60   0.00     33   0.12     33     839     7    prepares 213,206,198,206,200,196,223
cs-swing-rot                             0.81   0.06  17.76   0.00     67   0.00     17     845     7    prepares 375,360,340,350,406,327,376
cs-swing                                 0.83   0.12  16.88      -     67   0.12     33     842     7    prepares 389,343,393,402,351,333,359
cs-d                                     0.14   0.00   6.02   0.00     33   0.00     17     842     7    prepares 197,187,197,195,190,195,199
    1920x1080 px, 60.000000 Hz (current)

# rerun, landscape cut (the first cs-d pass above had one 400 ms stall during play, while the orchestrator made CDP calls on the kiosk)
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-d                                     0.08   0.00   3.90      -     33   0.00     17     842     7    prepares 188,176,174,186,186,174,170
cs-swing                                 0.31   0.00  11.22   0.00     50   0.00     17     841     7    prepares 224,234,233,241,222,212,227
cs-d                                     0.11   0.00   5.63      -     33   0.00     17     843     7    prepares 173,175,165,172,171,187,169
```

### Round 2 (an earlier set, superseded: Swing with a 22 to 34 degree pivot swing and a glow drift to 1.06, Spring, Stage with a glow drift)

```
# landscape pass 1
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-d                                     0.14   0.00   6.58      -     33   0.00     17     841     7    prepares 170,164,173,173,175,188,182
cs-swing                                 0.94   0.48  18.48   0.00    300   0.00     17     831     7  300@play  prepares 225,206,216,209,211,217,231
cs-spring                                0.31   0.00  12.09   0.00     50   0.00     17     841     7    prepares 214,207,215,221,221,205,225
cs-stage                                 0.42   0.00  15.96      -     67   0.00     17     842     7    prepares 228,229,210,219,211,221,241
an-d                                     0.47   0.00  11.41      -     67   0.00     17     843     7    prepares 343,342,341,371,340,339,338
an-swing                                 1.25   0.15  19.61   0.00    367   0.12     33     843     7  367@prepare  prepares 406,440,452,802,417,435,436
an-spring                                0.56   0.09   9.29   0.00     67   0.24     33     839     7    prepares 493,444,430,414,406,421,410
an-stage                                 0.47   0.00   9.77   0.00     67   0.00     17     840     7    prepares 406,406,414,393,433,410,421
# landscape pass 2
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
an-stage                                 0.50   0.00  10.23      -     67   0.00     17     841     7    prepares 457,404,411,411,396,393,440
an-spring                                0.64   0.12  10.50   0.00     67   0.24     33     839     7    prepares 400,415,417,425,457,422,453
an-swing                                 0.72   0.12  12.43   0.00     67   0.12     33     840     7    prepares 430,410,414,411,416,421,437
an-d                                     0.50   0.00  12.08      -     67   0.00     17     843     7    prepares 344,343,341,356,342,339,355
cs-stage                                 0.36   0.03  12.37   0.00     50   0.00     17     842     7    prepares 234,239,215,243,237,211,224
cs-spring                                0.28   0.00  10.87      -     50   0.00     17     845     7    prepares 223,222,223,200,212,215,243
cs-swing                                 0.67   0.00  23.53      -    183   0.00     17     843     7  183@prepare  prepares 211,220,207,406,215,223,198
cs-d                                     0.14   0.00   6.49      -     34   0.00     17     841     7    prepares 203,178,194,181,181,189,186
# portrait pass 1
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-d                                     0.19   0.00   7.87   0.00     50   0.00     17     842     7    prepares 229,199,208,203,210,205,207
cs-swing                                 0.64   0.06  15.33   0.00     67   0.24     33     840     7    prepares 328,284,305,320,369,340,332
cs-spring                                0.92   0.20  18.31   0.00     83   0.71     33     838     7    prepares 319,319,353,341,329,352,339
cs-stage                                 1.28   0.26  24.18   0.00     83   0.12     33     840     7    prepares 351,331,371,394,339,371,389
# portrait pass 2
spots                                    all%  play%  load% trans%  worst  entr% eworst eframes plays  big stalls
cs-stage                                 0.92   0.14  19.44   0.00     83   0.00     17     843     7    prepares 317,330,390,382,330,323,346
```

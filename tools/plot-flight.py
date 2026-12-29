#!/usr/bin/env python3
"""Plot Heli Tach log JSON: %RPM and confidence over time.
Usage: plot-flight.py <log.json> <out.png>
"""
import json, statistics, sys
from datetime import datetime, timezone, timedelta
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

log_path, out_path = sys.argv[1], sys.argv[2]
d = json.load(open(log_path))
pst = timezone(timedelta(hours=-8))
times, pct, conf = [], [], []
for e in d:
    times.append(datetime.fromisoformat(e["t"].replace("Z", "+00:00")).astimezone(pst))
    pct.append(e["percent"])
    conf.append(e["confidence"] or 0)

# 30 s rolling median of confident points
roll_t, roll_p = [], []
t0 = times[0].timestamp()
secs = [t.timestamp() - t0 for t in times]
for center in range(0, int(secs[-1]) + 1, 10):
    vals = [p for s, p, c in zip(secs, pct, conf)
            if abs(s - center) <= 15 and c >= 0.3]
    if len(vals) >= 8:
        roll_t.append(datetime.fromtimestamp(t0 + center, pst))
        roll_p.append(statistics.median(vals))

fig, (ax, ax2) = plt.subplots(2, 1, figsize=(14, 7.5), sharex=True,
                              gridspec_kw={"height_ratios": [3, 1], "hspace": 0.08})
fig.patch.set_facecolor("#101014")
for a in (ax, ax2):
    a.set_facecolor("#101014")
    a.tick_params(colors="#cccccc")
    for s in a.spines.values():
        s.set_color("#44444c")
    a.grid(color="#2c2c34", linewidth=0.6)

ax.axhspan(101, 102, color="#2ecc71", alpha=0.22)
ax.text(times[0], 102.35, "green zone 101–102%", color="#2ecc71", fontsize=10)
ax.axhline(100, color="#888888", linewidth=0.8, linestyle="--")

low = [(t, p) for t, p, c in zip(times, pct, conf) if c < 0.3]
high = [(t, p) for t, p, c in zip(times, pct, conf) if c >= 0.3]
ax.scatter([t for t, _ in low], [p for _, p in low], s=3, color="#666670",
           alpha=0.35, label="low confidence (<0.3)", rasterized=True)
ax.scatter([t for t, _ in high], [p for _, p in high], s=5, color="#4db2ff",
           alpha=0.55, label="confident (≥0.3)", rasterized=True)
ax.plot(roll_t, roll_p, color="#ffd23f", linewidth=2.2,
        label="30 s rolling median (confident)")
ax.set_ylim(55, 115)
ax.set_ylabel("% RPM", color="#eeeeee", fontsize=12)
ax.set_title("Heli Tach — R44 N129ES, Dec 28 2026 (acoustic estimate, phone on knee)",
             color="#ffffff", fontsize=14, loc="left")
ax.annotate("idle ~70–75%", xy=(times[0] + timedelta(minutes=7), 73),
            xytext=(times[0] + timedelta(minutes=3.2), 62),
            color="#ffd23f", fontsize=11,
            arrowprops=dict(color="#ffd23f", arrowstyle="->"))
ax.annotate("spool-up to governed", xy=(times[0] + timedelta(minutes=9.2), 101.7),
            xytext=(times[0] + timedelta(minutes=10.5), 88),
            color="#ffd23f", fontsize=11,
            arrowprops=dict(color="#ffd23f", arrowstyle="->"))
ax.annotate("101.7% → 102.0% drift", xy=(times[0] + timedelta(minutes=36), 102.0),
            xytext=(times[0] + timedelta(minutes=29), 108),
            color="#ffd23f", fontsize=11,
            arrowprops=dict(color="#ffd23f", arrowstyle="->"))
ax.legend(facecolor="#1a1a20", labelcolor="#dddddd", loc="lower right", fontsize=10)

ax2.scatter(times, conf, s=3, color="#4db2ff", alpha=0.4, rasterized=True)
ax2.axhline(0.3, color="#ffd23f", linewidth=1, linestyle="--")
ax2.set_ylim(-0.05, 1.05)
ax2.set_ylabel("confidence", color="#eeeeee", fontsize=12)
ax2.set_xlabel("time (PST)", color="#eeeeee", fontsize=12)
ax2.xaxis.set_major_formatter(mdates.DateFormatter("%H:%M", tz=pst))
ax2.xaxis.set_major_locator(mdates.MinuteLocator(interval=5))

fig.savefig(out_path, dpi=160, facecolor=fig.get_facecolor(),
            bbox_inches="tight")
print(f"wrote {out_path}: {len(d)} entries, {times[0]:%H:%M:%S}–{times[-1]:%H:%M:%S} PST")

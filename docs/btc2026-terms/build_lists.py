"""Build Names & terms lists per stage per day for BTC2026.

Base = the operator's current phrases.json minus 2024-only names.
Per stage/day additions are hand-picked from https://bitcointhailand.co/api/schedule
(EN/TH sessions -> English box, TH/EN sessions -> Thai box).
Writes <out>/<stage>-day<N>.json (drop-in phrases.json) and .txt (paste into the desk).
"""
import json, sys, pathlib

base_path, out_dir = sys.argv[1], pathlib.Path(sys.argv[2])
base = json.load(open(base_path))
DROP = {"Jimmy Song", "Luke Childs", "Andreas Kohl", "Aekasitt", "Machankura", "YakiHonne", "หมอเอก"}
base = {k: [p for p in v if p not in DROP] for k, v in base.items()}
# Event-wide sponsor/promo terms, in every list.
ALWAYS = {"en": ["Lonlaam", "lonlaam.com"], "th": ["ล้นหลาม", "Lonlaam", "lonlaam.com"]}
base = {k: v + [p for p in ALWAYS[k] if p not in v] for k, v in base.items()}

LISTS = {
    ("main", 1): {
        "en": ["Michael Rosen", "game theory", "nation-state", "Jimmy Kostro", "Thai baht"],
        "th": [
            "อุดมศักดิ์ รักวงษ์วาน", "อุดมศักดิ์", "อาจารย์เอ็ม",
            "บุณยวีย์ พลายพันธุ์", "บุณยวีย์",
            "พัณณ์ชิตา อัศวธีรานันท์", "พัณณ์ชิตา",
            "ณพล หงสกุลวสุ", "ณพล",
            "โศธิดา โชติวิจิตร", "โศธิดา",
            "วิชิต ซ้ายเกล้า", "ดร.วิชิต",
            "สหรัฐ อนุวัตเมธี",
            "โสภณ พรโชคชัย", "ดร.โสภณ",
            "เต็มยศ ปาลเดชพงศ์", "ดร.เต็มยศ",
            "พันธ์ พะเนียงเวทย์",
            "วรินท์มาศ ปัญญาดี", "วรินท์มาศ",
            "จิรวัฒน์ ตั้งปณิธานนท์", "ดร.จิรวัฒน์",
            "โช๊ค โชกุล", "สัญชัย ปอปลี", "Sanjay Popli",
            "Thai Ratel",
            "วัชราภรณ์ ดอนแสง", "วัชราภรณ์",
            "โฉลก สัมพันธารักษ์",
            "พิริยะ สัมพันธารักษ์",
            "stablecoin", "สเตเบิลคอยน์", "ควอนตัม", "quantum", "Q-Day",
            "รัฐสวัสดิการ", "อสังหาฯ", "macro hedge",
        ],
    },
    ("citadel", 1): {
        "en": [
            "Kevin Loaec", "Dan Gould", "Luis Schwab", "Piccolo",
            "Zach Wizenberg", "Gaelle Wizenberg", "Wizenberg",
            "Keypleb", "Marek Feder", "Jimmy Kostro", "orange pill", "orange-pill",
            "Soft Simon", "Mineey", "Paperpsych",
            "Floresta", "Utreexo", "Payjoin",
            "bit_aloo", "Stratum V2", "mining pool", "mining decentralization",
            "thesvn", "L402", "ngx-l402", "NGINX",
            "Neil Woodfine", "Jack Tinney", "AQUA", "AQUA Pay", "Bitcoin maxi",
        ],
        "th": [
            "พิริยะ สัมพันธารักษ์",
            "อรรถพล สุคนธาภิรมย์", "นพ.อรรถพล", "หมออรรถพล",
            "เทวพจน์ สัมพันธารักษ์", "เทวพจน์",
            "Deep State", "รัฐลึก", "New World Order",
            "Mass Psychosis", "Mass Surveillance",
        ],
    },
    ("workshop", 1): {
        "en": [
            "Hypno", "Seed Keys", "seed backup",
            "Rama Gan", "Penlock", "Shamir", "SLIP39",
            "Kevin Loaec", "Wizardsardine", "Liana", "Liana wallet",
            "Sahil Kaura", "Jimmy Kostro",
            "Andy Wong", "Self Custody Academy",
            "Neil Woodfine",
        ],
        "th": [
            "เตชินท์ เกษรพันธ์", "เตชินท์",
            "สิรภพ นิลบดี", "สิรภพ",
            "ธนกฤต เส็งหนองแบน", "ธนกฤต",
            "ปฏิภาณ เจนซื่อตรง", "ปฏิภาณ",
            "ชาญวุฒิ นรชาญ", "ชาญวุฒิ",
            "Phylax", "entropy", "เอนโทรปี",
        ],
    },
    ("main", 2): {
        "en": [],
        "th": [
            "ภัทรพล นวลใย", "ภัทรพล",
            "พฤกษ์ สระศรีทอง", "ดร.พฤกษ์",
            "โชติพันธุ์ เตียวิวัฒน์", "โชติพันธุ์",
            "ชวัล รัตนกิจตระกูล",
            "ลภัสรดา พิพัฒน์", "ลภัสรดา",
            "Piccolo",
            "ชุมพล วงศ์มติกุล", "ชุมพล", "Age of Bitcoin",
            "ณภัทร ขาวสุวรรณ",
            "ถนอม เกตุเอม", "สิรภพ นิลบดี", "สิรภพ",
            "กวี ชูกิจเกษม", "ปกเขตร รัชกิจประการ", "ปกเขตร",
            "ณัทสุดา พุกกะณะสุต", "ณัทสุดา",
            "พีรพัฒน์ หาญคงแก้ว", "พีรพัฒน์",
            "ภัทราวุธ ดำราษฎร์", "ภัทราวุธ",
            "ณัฐยศ สีหาบัว", "ณัฐยศ",
            "ศิธา ทิวารี", "นที เทพโภชน์", "ดร.นที",
            "ธัญญลักษณ์ โควินทเศรษฐ", "ธัญญลักษณ์",
            "วิชิต ซ้ายเกล้า", "ดร.วิชิต",
            "จักรพงษ์ เมษพันธุ์", "จักรพงษ์",
            "จุรานนท์ บุระผากา", "จุรานนท์",
            "ณภัสนันท์ ฉัตรชยาลดาสิริ", "ณภัสนันท์",
            "สุทธิเกียรติ ศิริวรเดชกุล", "สุทธิเกียรติ",
            "ฮาบิ๊บ คอแด๊ะ",
            "ศรัณย์ วิริยะศิริพงศ์", "ศรัณย์",
            "จุฑารัตน์ สิงห์แก้ว", "จุฑารัตน์",
            "พิริยะ สัมพันธารักษ์",
            "Bitcoin treasury", "treasury company", "AI", "เอไอ", "data center",
            "difficulty adjustment", "collateral", "scam", "Scam as a service",
        ],
    },
    ("citadel", 2): {
        "en": [
            "Manuel Mueller-Frank", "game theory", "decentralization",
            "Shambhavi Soni", "Mango", "Mineey", "Napatsanun",
            "Captain Hashrate", "mining pool",
            "Veronika Dorson", "ZEUS", "ZEUS wallet",
            "Yuvicc", "Bitcoin Kernel", "libbitcoinkernel",
            "Fabian", "Marek", "Stanka",
        ],
        "th": [
            "Piccolo", "home mining", "Bitaxe", "ASIC",
            "สิรภพ นิลบดี", "สิรภพ",
            "ชลธิศ มณีวงษ์", "ชลธิศ",
            "ศุภกฤษฎ์ บุญสาตร์", "ศุภกฤษฎ์", "Secure Element",
            "MEKHA", "เมฆา",
            "ชาญวุฒิ นรชาญ", "ชาญวุฒิ", "Smart Coin",
            "พฤกษ์ สระศรีทอง", "ดร.พฤกษ์", "Inw Cash", "PoS",
            "ศักรินทร์ บริสุทธิ์", "ศักรินทร์",
            "ปิยะพงษ์ ภู่ขำ", "ปิยะพงษ์",
            "เตชินท์ เกษรพันธ์", "เตชินท์",
            "จุรานนท์ บุระผากา", "จุรานนท์",
            "ภูวิศ พึ่งแผ่นดิน", "ภูวิศ",
            "วัชรพงศ์ ฤทธิ์คัมภีร์", "วัชรพงศ์",
            "Bitcoin Maxxing", "รันโหนด",
        ],
    },
    ("workshop", 2): {
        "en": [],
        "th": [
            "วัชราภรณ์ ดอนแสง", "วัชราภรณ์", "CodeKids",
            "ชาญวุฒิ นรชาญ", "ชาญวุฒิ", "Smart Coin",
            "พฤกษ์ สระศรีทอง", "ดร.พฤกษ์", "Inw Cash", "PoS",
            "สิรภพ นิลบดี", "สิรภพ",
            "กฤตนัย เพียรเจริญ", "กฤตนัย",
            "MEKHA", "เมฆา",
            "พิริยะ สัมพันธารักษ์", "อาจารย์ต๊ำ",
            "ภูวิศ พึ่งแผ่นดิน", "ภูวิศ",
            "multisig", "มัลติซิก",
        ],
    },
}

out_dir.mkdir(parents=True, exist_ok=True)
for (stage, day), extra in LISTS.items():
    lists = {}
    for lang in ("en", "th"):
        seen, merged = set(), []
        for p in base[lang] + extra[lang]:
            if p.casefold() not in seen:
                seen.add(p.casefold())
                merged.append(p)
        assert len(merged) <= 500 and all(len(p) <= 200 for p in merged)
        lists[lang] = merged
    name = f"{stage}-day{day}"
    (out_dir / f"{name}.json").write_text(json.dumps(lists, ensure_ascii=False, indent=2) + "\n")
    (out_dir / f"{name}.txt").write_text(
        f"{name}\n\n== English box ==\n" + "\n".join(lists["en"])
        + "\n\n== Thai box ==\n" + "\n".join(lists["th"]) + "\n"
    )
    print(f"{name}: en {len(lists['en'])}, th {len(lists['th'])}")

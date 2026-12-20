#!/usr/bin/env python3
"""Собирает site/data/data.json из открытых данных LA County Environmental Health.

Источники (ArcGIS Hub округа, обновляются раз в квартал, окно — 3 года):
  * Restaurant and Market Inspections  (CSV, ищется самый свежий по названию)
  * Restaurant and Market Violations   (CSV, связан с инспекциями по SERIAL NUMBER)
  * Restaurant and Market Inventory    (Feature Service с координатами)

Запуск:  python3 build_data.py
Скрипт сам находит самые свежие версии наборов, поэтому его можно
гонять по расписанию (cron / GitHub Actions) — данные будут обновляться.
"""
import csv, io, json, math, os, re, statistics, sys, time, datetime, urllib.request, urllib.parse, uuid

ORG = "RmCCgQtiZLDCtblq"  # LA County
ARC = "https://www.arcgis.com/sharing/rest"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "site", "data", "data.json")
CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".cache")
EPOCH = datetime.date(2000, 1, 1)


def get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": "la-food-safety-map/1.0"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                data = r.read()
                return data if binary else json.loads(data)
        except Exception as e:  # noqa
            if attempt == 3:
                raise
            print(f"  retry {url[:80]}… ({e})")
            time.sleep(3 * (attempt + 1))


def search(title, typ):
    q = f'title:"{title}" AND orgid:{ORG} AND type:"{typ}"'
    url = f"{ARC}/search?" + urllib.parse.urlencode(
        {"q": q, "f": "json", "num": 50, "sortField": "modified", "sortOrder": "desc"})
    res = [r for r in get(url)["results"] if title.lower() in r["title"].lower()]
    if not res:
        sys.exit(f"Не найден набор: {title}")
    # Самое свежее окно данных: сортируем по концу периода в названии, затем по дате изменения
    def end_date(r):
        m = re.findall(r"(\d{2})/(\d{2})/(\d{4})", r["title"])
        return (m[-1][2] + m[-1][0] + m[-1][1]) if m else "0"
    res.sort(key=lambda r: (end_date(r), r["modified"]), reverse=True)
    return res[0]


def download_csv(item):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{item['id']}_{item['modified']}.csv")
    if not os.path.exists(path):
        print(f"  скачиваю {item['title']}…")
        data = get(f"{ARC}/content/items/{item['id']}/data", binary=True)
        with open(path, "wb") as f:
            f.write(data)
    raw = open(path, "rb").read()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")
    return list(csv.DictReader(io.StringIO(text)))


def inventory(item):
    url = item["url"].rstrip("/") + "/0/query"
    rows, offset = [], 0
    while True:
        params = {"where": "1=1", "outFields": "FACILITY_ID,LATITUDE,LONGITUDE",
                  "returnGeometry": "false", "f": "json",
                  "resultOffset": offset, "resultRecordCount": 2000, "orderByFields": "ObjectId"}
        d = get(url + "?" + urllib.parse.urlencode(params))
        feats = d.get("features", [])
        rows += [f["attributes"] for f in feats]
        if not feats or not d.get("exceededTransferLimit"):
            break
        offset += len(feats)
    return rows


# ---- Проверка координат --------------------------------------------------
# У ~5% записей округа координаты ошибочны (иногда на десятки км). Каждый адрес
# перепроверяется пакетным геокодером Бюро переписи США (бесплатный, без ключа);
# результаты кэшируются в .cache/geocode.json, поэтому повторные сборки быстрые.
CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/addressbatch"
GEO_CACHE = os.path.join(CACHE, "geocode.json")


def meters(a, b):
    return math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 111000 * math.cos(math.radians(34)))


def census_batch(rows):
    """rows: [(key, street, city, zip)] → {key: (lat, lon, 'Exact'|'Non_Exact', matched_zip) | None}"""
    buf = io.StringIO()
    w = csv.writer(buf)
    for i, (k, street, city, z) in enumerate(rows):
        w.writerow([i, street, city, "CA", z])
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"benchmark\"\r\n\r\nPublic_AR_Current\r\n"
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"addressFile\"; filename=\"a.csv\"\r\n"
            f"Content-Type: text/csv\r\n\r\n").encode() + buf.getvalue().encode() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(CENSUS, data=body, headers={
        "Content-Type": f"multipart/form-data; boundary={boundary}", "User-Agent": "vetted-la/1.0"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=900) as r:
                text = r.read().decode("utf-8", "replace")
            break
        except Exception as e:  # noqa
            if attempt == 3:
                print(f"  геокодер недоступен ({e}), оставляю координаты округа")
                return {}
            time.sleep(10 * (attempt + 1))
    out = {}
    for rec in csv.reader(io.StringIO(text)):
        if not rec or not rec[0].isdigit():
            continue
        key = rows[int(rec[0])][0]
        if len(rec) > 5 and rec[2] == "Match" and rec[5]:
            lon, lat = map(float, rec[5].split(","))
            mz = re.search(r"(\d{5})\s*$", rec[4])
            out[key] = (round(lat, 6), round(lon, 6), rec[3], mz.group(1) if mz else "")
        else:
            out[key] = None
    return out


def geocode_all(addrs):
    """addrs: set of (street, city, zip) → dict key → result; с кэшем."""
    try:
        cache = json.load(open(GEO_CACHE))
    except Exception:  # noqa
        cache = {}
    keyf = lambda a: "|".join(a)
    todo = [(keyf(a), *a) for a in addrs if keyf(a) not in cache]
    print(f"  геокодирую {len(todo)} новых адресов (в кэше {len(cache)})…")
    for i in range(0, len(todo), 5000):
        cache.update(census_batch(todo[i:i + 5000]))
        os.makedirs(CACHE, exist_ok=True)
        json.dump(cache, open(GEO_CACHE, "w"))
    return {k: cache.get(k) for k in map(keyf, addrs)}


def fix_coords(out):
    """Сверяет координаты округа с геокодером. Флаг в конце записи:
    0 — координаты округа подтверждены, 1 — исправлены геокодером, 2 — не проверены и подозрительны."""
    clean = lambda a: re.sub(r"\s*(#|STE\b|SUITE\b|UNIT\b|SPC\b|BLDG\b).*$", "", a, flags=re.I).strip()
    addrs = {(clean(f[2]), f[3], f[4]) for f in out}
    geo = geocode_all(addrs)
    byzip = {}
    for f in out:
        byzip.setdefault(f[4], []).append((f[5], f[6]))
    med = {z: (statistics.median(p[0] for p in v), statistics.median(p[1] for p in v)) for z, v in byzip.items()}
    fixed = suspicious = 0
    for f in out:
        g = geo.get("|".join((clean(f[2]), f[3], f[4])))
        cur = (f[5], f[6])
        flag = 0
        if g:
            lat, lon, kind, mz = g
            d = meters(cur, (lat, lon))
            zip_ok = not mz or mz == f[4]
            if (kind == "Exact" and d > 150) or (kind == "Non_Exact" and zip_ok and d > 1000):
                f[5], f[6] = round(lat, 5), round(lon, 5)
                flag = 1
                fixed += 1
        elif len(byzip[f[4]]) >= 5 and meters(cur, med[f[4]]) > 5000:
            flag = 2
            suspicious += 1
        f.append(flag)
    print(f"  координаты: исправлено {fixed}, не удалось проверить и подозрительны {suspicious}")
    return fixed, suspicious


# ---- Категории нарушений -------------------------------------------------
# (категория, ключевые слова в описании, русский перевод)
ITEMS = [
    # Округ описывает каждый пункт как ТРЕБОВАНИЕ («грызунов нет»), а в отчёт он попадает,
    # когда требование НАРУШЕНО. Поэтому русские названия — это найденная проблема.
    # Порядок важен: первое совпадение побеждает (NON-FOOD раньше FOOD CONTACT).
    ("closure", ["PERMIT SUSPEN", "INTENT TO SUSPEND", "SUSPENDED, REVOKED", "SUSPENSION OR REVOCATION"], "Разрешение приостановлено — заведение закрывали"),
    ("impound", ["IMPOUND"], "Небезопасную еду или оборудование изъяли / уничтожили"),
    ("multi", ["MULTIPLE MAJOR"], "Сразу несколько серьёзных нарушений — повышенный риск"),
    ("vermin", ["RODENT PROOF"], "Здание не защищено от грызунов"),
    ("vermin", ["RODENTS"], "Обнаружены грызуны, насекомые, птицы или животные"),
    ("water", ["SEWAGE"], "Проблемы с канализацией и сточными водами"),
    ("water", ["HOT AND COLD WATER", "HOT WATER AVAILABLE", "WATER AVAILABLE"], "Не было горячей или холодной воды"),
    ("temp", ["HOLDING TEMP"], "Еда хранилась при опасной температуре"),
    ("temp", ["COOLING"], "Еду неправильно охлаждали"),
    ("temp", ["REHEATING"], "Еду неправильно разогревали"),
    ("temp", ["COOKING TIME"], "Недостаточная температура или время готовки"),
    ("temp", ["TIME AS A PUBLIC"], "Нет контроля времени для еды вне холодильника"),
    ("hygiene", ["HANDS CLEAN"], "Персонал не мыл руки или неправильно использовал перчатки"),
    ("hygiene", ["HANDWASHING", "HAND SINK"], "Раковина для рук недоступна или без мыла/полотенец"),
    ("hygiene", ["DISCHARGE"], "У персонала выделения из глаз, носа или рта"),
    ("hygiene", ["EATING, DRINKING", "TOBACCO"], "Персонал ел, пил или курил на кухне"),
    ("hygiene", ["COMMUNICABLE"], "Больной сотрудник не был отстранён"),
    ("hygiene", ["PERSONAL CLEANLINESS"], "Нечистая одежда или нет головного убора"),
    ("clean", ["NONFOOD", "NON-FOOD"], "Грязные поверхности, не касающиеся еды"),
    ("contam", ["FOOD CONTACT SURFACES"], "Грязные или не продезинфицированные поверхности для еды"),
    ("contam", ["GOOD CONDITION"], "Испорченная или небезопасная еда"),
    ("contam", ["APPROVED SOURCE", "UNAPPROVED FOOD"], "Еда из неодобренного источника"),
    ("contam", ["SHELF STOCK", "SHELLSTOCK", "OYSTER"], "Нарушены правила для моллюсков и устриц"),
    ("contam", ["RETURNED"], "Возвращённую еду подавали повторно"),
    ("contam", ["VARIANCE", "HACCP"], "Нарушен план HACCP или спецпроцесс"),
    ("contam", ["SEPARATED AND PROTECTED"], "Еда не защищена — риск перекрёстного загрязнения"),
    ("contam", ["THAWING"], "Неправильная разморозка"),
    ("contam", ["FRUITS AND VEGETABLES"], "Фрукты и овощи не мыли"),
    ("contam", ["TOXIC"], "Химикаты неправильно хранятся или не подписаны"),
    ("contam", ["PROHIBITED FOODS"], "Подавали запрещённые продукты (школа/медучреждение)"),
    ("knowledge", ["KNOWLEDGE"], "Персонал не знает норм безопасности"),
    ("knowledge", ["CERTIFICATION", "FOOD HANDLER"], "Нет сертификата по безопасности пищи"),
    ("knowledge", ["PERSON IN CHARGE"], "Ответственного не было на месте"),
    ("knowledge", ["CONSUMER ADVISORY"], "Нет предупреждения о сырых блюдах"),
    ("clean", ["WAREWASH"], "Проблемы с мойкой посуды или дезинфекцией"),
    ("clean", ["EQUIPMENT/UTENSILS", "EQUIPMENT AND UTENSILS", "EQUIPMENT, SHELVING"], "Оборудование грязное или неисправное"),
    ("clean", ["EQUIPMENT, UTENSILS AND LINENS"], "Утварь и бельё хранятся неправильно"),
    ("clean", ["VENTILATION"], "Плохая вентиляция или освещение"),
    ("clean", ["THERMOMETERS"], "Нет термометров или они неточные"),
    ("clean", ["WIPING CLOTHS"], "Тряпки для протирки хранятся неправильно"),
    ("clean", ["PLUMBING"], "Неисправная сантехника"),
    ("clean", ["GARBAGE"], "Проблемы с мусором и контейнерами"),
    ("clean", ["TOILET"], "Туалет грязный или не оснащён"),
    ("clean", ["PREMISES", "VERMIN"], "Беспорядок в помещении, щели для вредителей"),
    ("clean", ["FLOORS", "WALLS", "CEILING", "PHYSICAL FACILITIES"], "Грязные или повреждённые полы, стены, потолок"),
    ("clean", ["FOOD PROPERLY STORED", "FOOD STORAGE", "FOOD ELEVATED"], "Еда хранится неправильно или без подписи"),
    ("clean", ["SELF SERVICE", "SELF-SERVICE"], "Проблемы в зоне самообслуживания"),
    ("admin", ["LABELED"], "Еда без маркировки или описана нечестно"),
    ("admin", ["SLEEPING"], "Кто-то жил или спал в помещении"),
    ("admin", ["SIGNS POSTED"], "Не вывешены обязательные таблички или отчёт"),
    ("admin", ["PERMITS AVAILABLE"], "Нет разрешений на месте"),
    ("admin", ["PLAN REVIEW"], "Ремонт без согласования"),
    ("admin", ["SAMPLES"], "Инспектор взял пробы"),
    ("admin", ["NO HEALTH CODE"], "Нарушений не обнаружено"),
    ("admin", ["ACIDIFICATION"], "Нарушены правила подкисления"),
]


def classify(desc):
    d = desc.upper()
    for cat, keys, ru in ITEMS:
        if any(k in d for k in keys):
            return cat, ru
    return "other", ""


def main():
    print("Ищу свежие наборы данных LA County…")
    it_insp = search("Environmental Health Restaurant and Market Inspections", "CSV")
    it_viol = search("Environmental Health Restaurant and Market Violations", "CSV")
    it_inv = search("Environmental Health Restaurant and Market Inventory", "Feature Service")
    for it in (it_insp, it_viol, it_inv):
        print("  •", it["title"], datetime.datetime.fromtimestamp(it["modified"] / 1000).date())

    insp = download_csv(it_insp)
    viol = download_csv(it_viol)
    print("  загружаю координаты из Inventory…")
    inv = {r["FACILITY_ID"]: (r["LATITUDE"], r["LONGITUDE"]) for r in inventory(it_inv)
           if r.get("LATITUDE") and r.get("LONGITUDE")}
    print(f"  инспекций {len(insp)}, нарушений {len(viol)}, точек {len(inv)}")

    # Справочник кодов нарушений
    codes, code_idx = [], {}
    by_serial = {}
    for v in viol:
        key = (v["VIOLATION CODE"].strip(), v["VIOLATION DESCRIPTION"].strip())
        if key not in code_idx:
            cat, ru = classify(key[1])
            code_idx[key] = len(codes)
            codes.append([key[0], re.sub(r"^#\s*\w+\.\s*", "", key[1]).strip(), cat, ru])
        try:
            pts = int(round(float(v["POINTS"] or 0)))
        except ValueError:
            pts = 0
        by_serial.setdefault(v["SERIAL NUMBER"].strip(), []).append(code_idx[key] * 16 + min(pts, 15))

    types, type_idx = [], {}
    facs = {}
    for r in insp:
        fid = r["FACILITY ID"].strip()
        try:
            dt = datetime.datetime.strptime(r["ACTIVITY DATE"].strip(), "%m/%d/%Y").date()
        except ValueError:
            continue
        day = (dt - EPOCH).days
        pe = r["PE DESCRIPTION"].strip()
        if pe not in type_idx:
            type_idx[pe] = len(types)
            types.append(pe)
        try:
            score = int(float(r["SCORE"]))
        except ValueError:
            score = None
        f = facs.setdefault(fid, {"insp": [], "last": -1})
        f["insp"].append([day, score, r["GRADE"].strip(), 1 if "OWNER" in r["SERVICE DESCRIPTION"] else 0,
                          sorted(by_serial.get(r["SERIAL NUMBER"].strip(), []))])
        if day >= f["last"]:
            f.update(last=day, name=r["FACILITY NAME"].strip(), addr=r["FACILITY ADDRESS"].strip(),
                     city=r["FACILITY CITY"].strip().title(), zip=r["FACILITY ZIP"].strip()[:5],
                     type=type_idx[pe], status=r["PROGRAM STATUS"].strip(), owner=r["OWNER NAME"].strip())

    out, no_geo, inactive = [], 0, 0
    for fid, f in facs.items():
        if fid not in inv:
            no_geo += 1
            continue
        if f.get("status") == "INACTIVE":
            inactive += 1
            continue
        lat, lng = inv[fid]
        f["insp"].sort(key=lambda x: -x[0])
        out.append([fid, f["name"], f["addr"], f["city"], f["zip"], round(float(lat), 5), round(float(lng), 5),
                    f["type"], f["owner"], f["insp"]])

    fixed, suspicious = fix_coords(out)
    days = [i[0] for f in facs.values() for i in f["insp"]]
    meta = {
        "built": datetime.datetime.now().isoformat(timespec="minutes"),
        "epoch": EPOCH.isoformat(),
        "from": (EPOCH + datetime.timedelta(min(days))).isoformat(),
        "to": (EPOCH + datetime.timedelta(max(days))).isoformat(),
        "sources": [{"title": it["title"].strip(), "id": it["id"],
                     "modified": datetime.datetime.fromtimestamp(it["modified"] / 1000).date().isoformat()}
                    for it in (it_insp, it_viol, it_inv)],
        "count": len(out), "skippedNoGeo": no_geo, "skippedInactive": inactive,
        "geoFixed": fixed, "geoSuspicious": suspicious,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump({"meta": meta, "types": types, "codes": codes, "f": out}, fh, separators=(",", ":"),
                  ensure_ascii=False)
    print(f"Готово: {len(out)} заведений → {OUT} ({os.path.getsize(OUT) / 1e6:.1f} МБ); "
          f"без координат {no_geo}, закрытых {inactive}")
    other = [c for c in codes if c[2] == "other"]
    if other:
        print("Неклассифицированные коды:", other)


if __name__ == "__main__":
    main()

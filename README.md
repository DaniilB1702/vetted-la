# Vetted — санитарный рейтинг LA

Веб-приложение: заведения Лос-Анджелеса на карте со строгим индексом безопасности по санитарным проверкам LA County.

## Запуск локально

```bash
python3 build_data.py          # скачать свежие данные округа → site/data/data.json
python3 -m http.server 8765 --directory site
```

Откройте http://localhost:8765

## Структура

- `build_data.py`: находит самые свежие наборы LA County (Inspections, Violations, Inventory) на ArcGIS Hub, склеивает их и пишет компактный `site/data/data.json`. Округ обновляет данные раз в квартал (окно — 3 года), так что скрипт достаточно запускать по расписанию.
- `site/scoring.js`: строгий индекс 0–100 и пресеты («Как у округа», «Строгий», «Параноик»).
- `site/hours.js`: часы работы, телефон и сайт из OpenStreetMap (Overpass), кэшируются на 14 дней.
- `site/app.js`: карта (MapLibre + векторные карты OpenFreeMap), список, фильтры, карточка заведения, избранное, настройки.

Избранное и настройки строгости хранятся в браузере (localStorage).

## Ограничения

- Pasadena, Long Beach и Vernon проверяют собственные департаменты, их в данных округа нет.
- Часы работы есть не у всех мест в OpenStreetMap. Для них кнопка «Открыть в Apple Картах» покажет часы Apple.

## Публикация

GitHub Actions (`.github/workflows/pages.yml`) при каждом пуше и каждый понедельник заново скачивает данные округа и выкладывает `site/` на GitHub Pages. Обновить вручную: вкладка Actions → «Build data and deploy» → Run workflow.

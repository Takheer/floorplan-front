# Локальный стенд распознавания

Стенд сравнивает сегментацию стен, дверей и окон на разных растровых планах.
Изображения читаются с диска и никуда не отправляются. Скрипт инференса не делает
сетевых запросов; сеть нужна только один раз для установки зависимостей и загрузки
весов.

## Текущий первый кандидат

`floorplan-to-3d-walls` — компактный ResNet34-UNet, выдающий четыре класса:
`floor`, `wall`, `door`, `window`. Он работает на CPU или Apple MPS. Это не готовый
детектор квартир: его задача — дать более надёжную структурную карту, из которой
следующий этап строит комнаты и объединяет их через входные двери.

Веса обучены на CubiCasa5K, поэтому используются здесь только для бесплатного
исследовательского сравнения. Они не подключены к приложению и не попадают в
коммерческий продукт. В текущей личной исследовательской сборке тот же checkpoint
доступен как выключаемый ONNX-режим в браузере. Подробности находятся в
[MODELS.md](./MODELS.md).

Raster2Seq также проверен как кандидат, но его официальный модуль
`MultiScaleDeformableAttention` отказывается собираться без CUDA. Поэтому на
текущем Apple Silicon Mac он зафиксирован в стенде, но не показан пользователю как
неработающая функция. Для его честного сравнительного запуска нужна Linux/CUDA
машина или отдельная адаптация/экспорт модели.

## Подготовка

```bash
python3 -m venv work/benchmark-venv
work/benchmark-venv/bin/python -m pip install -r benchmark/requirements.txt
git clone --depth 1 https://github.com/Yytsi/floorplan-to-3d.git work/floorplan-to-3d
mkdir -p work/floorplan-to-3d/weights
curl -L -o work/floorplan-to-3d/weights/best.safetensors \
  https://huggingface.co/Yytsi/floorplan-to-3d-walls/resolve/main/best.safetensors
curl -L -o work/floorplan-to-3d/weights/config.yaml \
  https://huggingface.co/Yytsi/floorplan-to-3d-walls/resolve/main/config.yaml
```

## Запуск на произвольных JPG/PNG

```bash
work/benchmark-venv/bin/python benchmark/run_segmentation.py \
  /путь/к/папке-с-планами \
  --weights work/floorplan-to-3d/weights/best.safetensors \
  --config work/floorplan-to-3d/weights/config.yaml \
  --out work/benchmark-results
```

Для каждого плана создаются:

- `overlay.png` — стены, двери и окна поверх исходника;
- `classes.png` — полная четырёхклассовая маска;
- `wall.png`, `door.png`, `window.png` — отдельные бинарные маски;
- `report.json` — время, доли классов и число связных компонентов.

Следующий этап сравнения требует эталонной ручной разметки хотя бы для 5–10 планов.
Без неё можно визуально сравнивать результаты, но нельзя честно посчитать IoU/F1 и
выбрать лучшую модель по числам.

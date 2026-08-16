# Статус моделей и лицензий

Стенд бесплатен и выполняет инференс локально. Однако бесплатность инструмента и
право включать конкретные веса в коммерческий продукт — разные вещи.

| Модель | Код | Веса/данные | Использование в этом проекте |
| --- | --- | --- | --- |
| `floorplan-to-3d-walls` | MIT | обучена на CubiCasa5K (CC BY-NC 4.0) | только исследовательское сравнение |
| CubiCasa5K/FloorTrans | лицензия репозитория CC BY-NC 4.0 | CC BY-NC 4.0 | только исследовательское сравнение |
| DeepFloorplan | GPL-3.0 | происхождение каждого набора данных и весов проверяется отдельно | не включать в приложение без аудита |
| Raster2Seq | MIT | лицензия зависит от выбранного checkpoint и его обучающего датасета | код допустим; CubiCasa-checkpoint — только исследовательский |
| ONNX Runtime Web | MIT | не содержит прикладной модели | допустим для продуктовой локальной сборки |

Для продуктового режима нужен checkpoint, обученный на собственных планах или на
датасете с явно разрешённым коммерческим использованием. Эта таблица — техническая
фиксация ограничений, а не юридическое заключение.

Источники:

- <https://github.com/Yytsi/floorplan-to-3d>
- <https://huggingface.co/Yytsi/floorplan-to-3d-walls>
- <https://github.com/CubiCasa/CubiCasa5k/blob/master/LICENSE>
- <https://github.com/zlzeng/DeepFloorplan>
- <https://github.com/Cornell-VAILab/Raster2Seq>
- <https://github.com/microsoft/onnxruntime>

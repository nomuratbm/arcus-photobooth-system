# Kiosk live face detection benchmark

The project brief targets about 10 completed detections per second on the event kiosk. Keep the camera preview and hat visible during the run. Live frames use a provisional 320 px longest edge and a 10 Hz submission cap. The still-image detector keeps its existing configuration.

## Run on the event kiosk

1. Start a production build with the event camera and browser. Open the camera page and wait for face detection to load.
2. Open `/camera?vision-benchmark&vision-edge=320&vision-hz=10`. The browser console prints one sample per roughly 20 seconds. Discard the first sample after loading.
3. Compare 256, 320, and 384 px at 10 Hz. If none balances landmark stability and CPU use, compare 8 and 12 Hz where useful. Alternate configurations and collect five steady samples per finalist. Keep the camera, lighting, browser, and pose sequence consistent. Include a face moving across the preview and a face at normal guest distance.
4. During each sample, record browser CPU usage with the OS process monitor. Include the browser subprocesses and record whether CPU is reported as a share of the whole machine or relative to one logical core. Use the same convention on every run. Record the idle preview separately if measuring overhead.
5. Compare median and range for completed detections per second and browser CPU. Record detection errors, whether the hat tracks during movement, and whether faces are detected at guest distance. Each successful response counts as a detection pass, even if no face was found. The separate face count helps check that the detector was producing usable results.

| Device and browser | Edge | Cap | Completed detections/s | Browser CPU | Errors and preview notes |
| --- | ---: | ---: | --- | --- | --- |
| Event kiosk pending | 320 px | 10 Hz | Pending | Pending | Pending |

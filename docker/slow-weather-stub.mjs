// Stage 13.3: a stand-in for Open-Meteo that answers after 1 s, so a progress-streaming call
// (get_weather_batch) takes several seconds and "one event per second" is easy to see.
//   node docker/slow-weather-stub.mjs        (listens on 4799)
import { createServer } from 'node:http';

createServer((_req, res) => {
  setTimeout(() => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ current: { temperature_2m: 21.5, wind_speed_10m: 3.2 }, current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' } }));
  }, 1000);
}).listen(4799, () => console.log('slow weather stub on :4799'));

import { TrackPoint } from './gpxParser';

export function generateGPX(points: TrackPoint[], name: string): string {
  if (points.length === 0) {
    throw new Error('Cannot generate GPX from empty points array');
  }

  // L9: Use the actual track start time for metadata, not the current time
  const dateStr = points[0].time.toISOString();

  let gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Ski GPX Analyzer" xmlns="http://www.topografix.com/GPX/1/1" xmlns:ski="urn:ski-gpx-analyzer:1">
  <metadata>
    <name>${escapeXml(name)}</name>
    <time>${dateStr}</time>
  </metadata>
  <trk>
    <name>${escapeXml(name)}</name>
    <trkseg>
`;

  for (const point of points) {
    if (point.segmentStart && point !== points[0]) gpx += '    </trkseg>\n    <trkseg>\n';
    const lat = point.lat.toFixed(7);
    const lon = point.lon.toFixed(7);
    const ele = point.ele.toFixed(1);
    const time = point.time.toISOString();
    const extensions: string[] = [];
    if (point.gpsSpeed !== undefined && Number.isFinite(point.gpsSpeed) && point.gpsSpeed >= 0) {
      extensions.push(`<ski:speed>${point.gpsSpeed / 3.6}</ski:speed>`);
    }
    if (point.accuracy !== undefined && Number.isFinite(point.accuracy) && point.accuracy > 0) {
      extensions.push(`<ski:accuracy>${point.accuracy}</ski:accuracy>`);
    }

    gpx += `      <trkpt lat="${lat}" lon="${lon}">
        <ele>${ele}</ele>
        <time>${time}</time>${extensions.length ? `\n        <extensions>${extensions.join('')}</extensions>` : ''}
      </trkpt>
`;
  }

  gpx += `    </trkseg>
  </trk>
</gpx>`;

  return gpx;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

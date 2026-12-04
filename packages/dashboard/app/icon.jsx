import { ImageResponse } from 'next/og';

export const size = { width: 48, height: 48 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
      gap: 4, borderRadius: 13, backgroundColor: '#C4EDB6' }}>
      {[23, 29, 19].map((height) => <div key={height} style={{ width: 4, height, borderRadius: 3,
        backgroundColor: '#194A37', transform: 'rotate(23deg)' }} />)}
    </div>,
    size,
  );
}

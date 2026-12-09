import { Platform } from 'react-native';

export function mapCoordinateUrl(lat: number, lng: number): string {
  if (Platform.OS === 'ios') {
    return `maps://?ll=${lat},${lng}`;
  }
  return `geo:${lat},${lng}?q=${lat},${lng}`;
}

export function mapDestinationUrl(destination: string): string {
  const encoded = encodeURIComponent(destination);
  if (Platform.OS === 'ios') {
    return `maps://?daddr=${encoded}`;
  }
  return `geo:0,0?q=${encoded}`;
}

export function mapUnavailableMessage(
  target: 'destination' | 'check-in' = 'destination'
): string {
  const app = Platform.OS === 'ios' ? 'Apple Maps' : 'Maps';
  return `${app} could not open this ${target}.`;
}

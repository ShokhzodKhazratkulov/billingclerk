import type { ComponentProps } from 'react';
import { Platform } from 'react-native';
import {
  SymbolView as BaseSymbolView,
  type SymbolViewProps,
  type AndroidSymbol,
  type SFSymbol,
  unstable_getMaterialSymbolSourceAsync,
} from '../../node_modules/expo-symbols/build/index.js';

export type { SFSymbol, AndroidSymbol, SymbolViewProps };
export { unstable_getMaterialSymbolSourceAsync };

const SF_TO_MATERIAL: Record<string, string> = {
  'arrow.right': 'arrow_forward',
  'arrow.left': 'arrow_back',
  'arrow.up': 'arrow_upward',
  'arrow.down': 'arrow_downward',
  'chevron.right': 'chevron_right',
  'chevron.left': 'chevron_left',
  'chevron.up': 'expand_less',
  'chevron.down': 'expand_more',
  checkmark: 'check',
  'checkmark.circle': 'check_circle',
  'checkmark.circle.fill': 'check_circle',
  xmark: 'close',
  'xmark.circle': 'cancel',
  'xmark.circle.fill': 'cancel',
  'exclamationmark.triangle': 'warning',
  'exclamationmark.triangle.fill': 'warning',
  'exclamationmark.circle': 'error',
  'exclamationmark.circle.fill': 'error',
  'exclamationmark.shield.fill': 'security',
  'wrench.and.screwdriver': 'build',
  'wrench.and.screwdriver.fill': 'build',
  gear: 'settings',
  gearshape: 'settings',
  'gearshape.fill': 'settings',
  'arrow.clockwise': 'refresh',
  'arrow.clockwise.circle.fill': 'refresh',
  'car.side': 'directions_car',
  'car.side.fill': 'directions_car',
  'truck.box': 'local_shipping',
  'truck.box.fill': 'local_shipping',
  camera: 'photo_camera',
  'camera.fill': 'photo_camera',
  photo: 'image',
  'photo.fill': 'image',
  'photo.on.rectangle': 'collections',
  lock: 'lock',
  'lock.fill': 'lock',
  'dollarsign.circle': 'attach_money',
  'dollarsign.circle.fill': 'attach_money',
  banknote: 'payments',
  'doc.text.magnifyingglass': 'search',
  signature: 'draw',
  map: 'map',
  'map.fill': 'map',
  wifi: 'wifi',
  'wifi.slash': 'wifi_off',
  'wifi.exclamationmark': 'wifi_off',
  phone: 'phone',
  'phone.fill': 'phone',
  message: 'chat',
  'message.fill': 'chat',
  ellipsis: 'more_horiz',
  'ellipsis.circle': 'more_horiz',
  'ellipsis.circle.fill': 'more_horiz',
  calendar: 'calendar_today',
  person: 'person',
  'person.fill': 'person',
  'person.2': 'groups',
  'person.2.fill': 'groups',
  'doc.text': 'description',
  'doc.text.fill': 'description',
  'building.2': 'domain',
  'building.2.fill': 'domain',
  envelope: 'mail',
  'envelope.fill': 'mail',
  number: 'tag',
  bell: 'notifications',
  'bell.fill': 'notifications',
  'bell.badge.fill': 'notifications_active',
  'bell.slash.fill': 'notifications_off',
  clock: 'schedule',
  'clock.fill': 'schedule',
  shield: 'security',
  'shield.fill': 'security',
  trash: 'delete',
  'trash.fill': 'delete',
  pencil: 'edit',
  'square.and.pencil': 'edit',
  'arrow.triangle.turn.up.right.diamond.fill': 'directions',
  'checkmark.seal.fill': 'verified',
  'checkmark.shield.fill': 'verified_user',
  'checkmark.icloud.fill': 'cloud_done',
  'exclamationmark.icloud.fill': 'cloud_off',
  'iphone.and.arrow.forward': 'cloud_upload',
  'arrow.forward.circle.fill': 'arrow_circle_right',
  'arrow.up.circle.fill': 'arrow_circle_up',
  'arrow.down.circle.fill': 'arrow_circle_down',
  'bolt.fill': 'flash_on',
  'bolt.slash.fill': 'flash_off',
  'car.fill': 'directions_car',
  'hand.thumbsup.fill': 'thumb_up',
  'exclamationmark.bubble.fill': 'feedback',
  'location.fill': 'location_on',
  'info.circle.fill': 'info',
  circle: 'radio_button_unchecked',
  magnifyingglass: 'search',
  'person.crop.circle.badge.checkmark': 'how_to_reg',
  'phone.arrow.up.right': 'phone_forwarded',
  'car.side.arrowtriangle.up': 'publish',
  checklist: 'checklist',
  'minus.magnifyingglass': 'zoom_out',
  'plus.magnifyingglass': 'zoom_in',
  'rectangle.portrait.and.arrow.right': 'logout',
  'arrow.triangle.2.circlepath': 'sync',
  'message.badge': 'mark_chat_unread',
  'key.fill': 'vpn_key',
  'barcode.viewfinder': 'qr_code_scanner',
  'gauge.with.dots.needle.50percent': 'speed',
};

function resolveSymbolName(
  name: SymbolViewProps['name']
): SymbolViewProps['name'] {
  if (Platform.OS !== 'android') return name;
  if (typeof name !== 'string') return name;

  const androidName = SF_TO_MATERIAL[name] ?? 'help_outline';
  return {
    ios: name as SFSymbol,
    android: androidName as AndroidSymbol,
  };
}

export function SymbolView({
  name,
  fallback,
  ...props
}: ComponentProps<typeof BaseSymbolView>) {
  return (
    <BaseSymbolView
      name={resolveSymbolName(name)}
      fallback={fallback}
      {...props}
    />
  );
}

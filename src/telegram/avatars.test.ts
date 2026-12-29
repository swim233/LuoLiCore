import { describe, expect, it } from 'vitest';
import { avatarReports, chatPhotoOf, profilePhotoOf } from './avatars.js';
import type { TelegramRaw } from './message.js';

const group = { id: -1001, type: 'supergroup' as const, title: '读书会' };
const alice = { id: 11, is_bot: false, first_name: 'Alice' };

function raw(fields: Partial<TelegramRaw>): TelegramRaw {
  return { message_id: 1, date: 0, chat: group, from: alice, ...fields } as TelegramRaw;
}

describe('一条消息要报告的头像', () => {
  it('换群头像、删群头像的服务消息：群是 changed、removed，不报发言人', () => {
    const sizes = [{ file_id: 'f', file_unique_id: 'u', width: 160, height: 160 }];
    expect(avatarReports(raw({ new_chat_photo: sizes } as Partial<TelegramRaw>))).toEqual([
      { subject: { kind: 'group', id: '-1001' }, change: 'changed' },
    ]);
    expect(avatarReports(raw({ delete_chat_photo: true } as Partial<TelegramRaw>))).toEqual([
      { subject: { kind: 'group', id: '-1001' }, change: 'removed' },
    ]);
  });
});

describe('Bot API 的结果里的头像', () => {
  it('getChat：photo 的小图；没有 photo 是没有头像；样子不对抛错', () => {
    const photo = {
      small_file_id: 'small',
      small_file_unique_id: 'u-small',
      big_file_id: 'big',
      big_file_unique_id: 'u-big',
    };
    expect(chatPhotoOf({ id: -1001, type: 'supergroup', photo })).toEqual({
      fileId: 'small',
      uniqueId: 'u-small',
    });
    expect(chatPhotoOf({ id: -1001, type: 'supergroup' })).toBeUndefined();
    expect(() => chatPhotoOf({ id: -1001, photo: { small_file_id: 1 } })).toThrow();
    expect(() => chatPhotoOf(null)).toThrow();
  });

  it('getUserProfilePhotos：第一张里面积最小的那一档，不看排列的先后', () => {
    const size = (side: number, id: string) => ({
      file_id: id,
      file_unique_id: `u-${id}`,
      width: side,
      height: side,
    });
    const result = {
      total_count: 2,
      photos: [[size(640, 'a640'), size(160, 'a160'), size(320, 'a320')], [size(80, 'older')]],
    };
    expect(profilePhotoOf(result)).toEqual({ fileId: 'a160', uniqueId: 'u-a160' });
  });
});

// 일정 장소 글 다듬기 (실측에서 나온 모양)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressVariants } from '../dist/map/service.js';

test('우편번호 · 쉼표가 섞인 장소 → 주소 검색용 후보', () => {
  assert.ok(addressVariants('03938, 가상시, 가상구 테스트로  1').includes('가상시 가상구 테스트로 1'));
});

test('층 · 지점 이름이 붙은 장소 → 뗀 후보도 만듦', () => {
  assert.ok(addressVariants('가상시 가상구 테스트로 1 모의몰가상점 3층').includes('가상시 가상구 테스트로 1'));
  assert.ok(addressVariants('가상시 가상구 테스트로 1 시험아파트 101동 1001호').includes('가상시 가상구 테스트로 1 시험아파트'));
});

test('이름만 있는 장소는 그대로 하나', () => {
  assert.deepEqual(addressVariants('모의 카페 본점'), ['모의 카페 본점']);
});

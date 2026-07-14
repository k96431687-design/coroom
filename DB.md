# DB.md — coroom Supabase 연동 정보

## 프로젝트

- Supabase 프로젝트명: `coroom`
- Project ID: `tgejwrboltazcovqxoxh`
- Project URL: `https://tgejwrboltazcovqxoxh.supabase.co`
- Publishable (anon) key: `sb_publishable_uRbJqQMVtIidp075E6tv1Q_fCeTwCnP`
  - 레거시 anon key(JWT)도 사용 가능하지만 신규 앱은 publishable key 사용 권장.
- 클라이언트에서는 `@supabase/supabase-js`로 위 URL + publishable key를 사용해 연결한다. (service_role 키는 절대 프론트엔드에 노출하지 않음)

## 스키마

### `rooms`

| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | smallint, PK | 회의실번호 1~6 |
| name | text | 회의실명 |
| capacity | smallint | 수용인원 |
| floor | text | 층 |
| equipment | text | 보유장비 (콤마 구분 문자열) |
| note | text, nullable | 비고 |

6개 행 seed 완료 (1~6번 회의실, PRD 7.1 표와 동일).

### `reservations`

| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid, PK, default `gen_random_uuid()` | |
| reservation_code | text, unique | 표시용 예약번호 (예: B2026071) |
| room_id | smallint, FK → rooms.id | |
| reserver_name | text | 예약자 |
| department | text | 부서 |
| title | text | 회의제목 |
| reservation_date | date | 예약일자 |
| start_time | time | 시작시간 |
| end_time | time | 종료시간 |
| status | text, check in ('confirmed','cancelled') | 확정/취소 |
| created_at | timestamptz, default now() | |
| updated_at | timestamptz, default now(), 트리거로 자동 갱신 | |

**제약조건**
- `end_time > start_time` (CHECK)
- `EXCLUDE USING gist`: 같은 `room_id` + 같은 날짜에서 `status='confirmed'`인 예약끼리 시간대 겹침 불가 → **더블 부킹은 INSERT/UPDATE 시 DB가 에러(23P01)로 거부한다.** 프론트엔드는 이 에러를 잡아 "이미 예약된 시간대입니다" 같은 사용자 메시지로 변환해야 함.
- 25건 데모 예약 데이터 seed 완료 (엑셀 `예약현황` 시트 기준, 2026-07-13 ~ 2026-07-19).
  - 참고: 원본 엑셀에는 3번 회의실 2026-07-13 16~18시(B2026071)와 16~17시(B2026086)가 둘 다 "확정"으로 겹쳐 있었음(더블 부킹 데이터 오류). DB 제약조건상 둘 다 confirmed로 넣을 수 없어 나중에 등록된 B2026086을 `cancelled`로 보정해서 seed함.

## RLS 정책 (MVP: 로그인 없는 사내 오픈 툴)

PRD는 Supabase Auth 기반 권한 분리를 제안했지만, 이번 구현은 **로그인 없이 이름/부서를 직접 입력하는 방식**(원본 엑셀과 동일한 UX)으로 단순화함. 추후 Auth 도입 시 정책을 강화할 것.

- `rooms`: 전체 공개 조회(select) 가능. insert/update/delete 정책 없음 → anon key로는 회의실 정보 수정 불가(SQL Editor/service_role로만 관리).
- `reservations`: 전체 공개 조회 가능, 누구나 insert 가능, 누구나 update 가능(취소 처리 = status를 'cancelled'로 UPDATE). delete 정책 없음 → 데이터는 항상 보존(soft delete만 가능).

## 프론트엔드 구현 시 참고

- 새 예약 INSERT 시 `reservation_code`는 클라이언트에서 생성 (예: `B` + 날짜/랜덤 조합, 혹은 Postgres 시퀀스로 대체 가능 — MVP는 클라이언트 생성으로 충분).
- 취소는 DELETE가 아니라 `status`를 `'cancelled'`로 UPDATE.
- 그리드는 `reservation_date` + `status='confirmed'`인 예약만 "점유"로 렌더링. `cancelled`는 빈 시간으로 취급.
- Realtime: `reservations` 테이블에 대해 postgres_changes 구독(insert/update)으로 다른 사용자의 예약 생성/취소를 실시간 반영.

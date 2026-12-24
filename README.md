# Tủ sách nghe

Web đọc và nghe truyện cá nhân. Giao diện chạy trên GitHub Pages; tài khoản, truyện và vị trí đọc nằm ở Supabase;
giọng đọc Piper (nguồn mở) được tạo ngay trên thiết bị của người nghe.

Repo này chỉ chứa code. Truyện có bản quyền nên web dành cho nghe cá nhân: đăng ký cần mã mời, và web không cho
công cụ tìm kiếm lập chỉ mục.

## Sử dụng

1. **Đăng ký** bằng tên đăng nhập, mật khẩu và mã mời. Người đăng ký đầu tiên là quản trị viên.
2. **Tạo truyện**: dán link `truyenfull.live` hoặc nhập tên. **Tìm truyện** dùng bộ lọc của trang nguồn
   (danh sách, thể loại, số chương). Truyện được kéo về khoảng 1 chương/giây, kể cả khi đã đóng web;
   chương chưa kéo tới vẫn mở được ngay.
3. **Nghe**: bấm phát ở màn chương, bấm vào một đoạn để nghe từ đoạn đó. Lần đầu dùng một giọng sẽ tải 28–77 MB.
   Hẹn giờ ngừng nghe: bấm icon đồng hồ trên thanh nghe, chọn số phút hoặc "Hết chương".
4. Vị trí đọc, giọng và tốc độ tự lưu theo tài khoản, dùng chung giữa các thiết bị.
5. Truyện ra chương mới: tạo lại đúng truyện đó, web chỉ lấy thêm các chương còn thiếu.
6. Tên hồ sơ: bấm bút chì cạnh lời chào để đổi. Tên đăng nhập không đổi.
7. **Quản trị**: đổi mã mời, xem danh sách tài khoản, đặt lại mật khẩu cho người quên. Không ai xem được mật khẩu cũ.

## Cài đặt Supabase (làm một lần)

1. Tạo project tại supabase.com, vùng Singapore.
2. **SQL Editor**: dán toàn bộ `supabase/schema.sql`, bấm Run. Kết quả hiện ra **mã mời**.
3. **Edge Functions**: tạo hàm tên `api`, dán `supabase/functions/api/index.ts`, rồi Deploy (giữ nguyên "Verify JWT" đang bật).
4. Điền Project URL và khóa công khai (publishable/anon) vào `web/config.js`, đẩy lên GitHub.

Không bao giờ đưa khóa `service_role`/secret hoặc mật khẩu cơ sở dữ liệu vào repo.

## Giới hạn cần biết

- Gói Supabase miễn phí: 500 MB (khoảng 25 truyện dài), tạm ngừng sau 1 tuần không hoạt động (vào Supabase bật lại).
- Trang nguồn không cho web khác dùng ảnh bìa, nên web tự vẽ bìa màu.
- Điện thoại có thể dừng tiếng khi khóa màn hình, tùy máy và trình duyệt.

## Phát triển

Cần [Deno](https://deno.com). Không cần Supabase: máy chủ thử chạy đúng schema và Edge Function thật.

```
deno run -A dev/server.ts        # http://localhost:8100, mã mời THUNGHIEM
deno test -A dev/api_test.ts
```

Giọng Bắc: [CakeByVPBank Piper v3](https://huggingface.co/CakeByVPBank/piper-pgl-v4-vi_VN-version39_epoch39), giấy phép MIT.
Giọng cũ: [Piper voices](https://huggingface.co/rhasspy/piper-voices). VAIS-1000 theo CC BY 4.0;
VIVOS theo CC BY-NC-SA 4.0 (chỉ dùng phi thương mại); 25hours không rõ giấy phép dữ liệu.
Giọng "cao, trẻ trung" và "ngọt ngào" là bản tinh chỉnh cao độ, nhịp và âm sắc từ bộ giọng Bắc.

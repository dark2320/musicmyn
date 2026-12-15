# Musicmyn — Devir Teslim Belgesi

> Bu dosya, projeyi hiç görmemiş bir oturumun **birebir kaldığı yerden devam edebilmesi** için yazıldı.
> Önce "Açık konular"ı oku — orada çözülmemiş bir sorun var.

**Konum:** `C:\Users\Casper\projects\musicmyn`
**Çalıştırma:** `node server.js` → http://127.0.0.1:5173
**Yayına alma:** `HOST=0.0.0.0 node server.js`
**Bağımlılık:** Yok. Derleme adımı yok, `node_modules` yok. Node 18+ (kullanıcıda v24).
**Boyut:** 41 dosya, ~7.700 satır.
**Dil:** Kod yorumları ve arayüz Türkçe (arayüzde TR/EN geçişi var). Kullanıcı Türkçe konuşuyor.

---

## 1. Proje nedir

Songless/Heardle tarzı müzik tahmin oyunu. Şarkının önce 0.1 saniyesi çalar, bilemezsen
süre uzar: `0.1s → 0.5s → 1s → 3s → 5s → açıklama`. Songless'tan farkı: kendi Spotify
hesabınla sınırsız oynanır, kendi çalma listelerin/sanatçıların havuz olur.

---

## 2. EN KRİTİK BAĞLAM: Spotify Kasım 2024 kısıtı

**Bu, projenin mimarisini belirleyen tek en önemli gerçek.** Spotify, 27 Kasım 2024'ten
sonra oluşturulan uygulamalar için şunları kapattı:

- `preview_url` (30 saniyelik mp3 bağlantısı) → **null döner**
- Recommendations, Related Artists
- Audio Features / Audio Analysis
- Featured Playlists, Category Playlists
- **Spotify'ın kendi ürettiği/editoryal tüm listeler** (Discover Weekly, Daily Mix, Radyo,
  "This Is …", Bugünün En İyileri). Kimlikleri `37i9dQZ...` ile başlar. **403/404 dönerler
  ve bunun çözümü yoktur** — ayar meselesi değil, Spotify tarafında engel.

Sonuç: "şarkının mp3'ünü çek çal" yolu yok. Bu yüzden **iki ses motoru** var (bkz. §4).

**Yeni bir Spotify özelliği eklerken önce o ucun hâlâ açık olduğunu doğrula.**

### 2.1 ⚠️ ÖLÇÜLMÜŞ GERÇEKLER — Spotify'ın belgeleri bu app için YANILTICI

Bunlar 2026-08-09'da kullanıcının **gerçek jetonuyla** `/api/dev/spotify` köprüsünden ölçüldü.
Tahmin değil, ölçüm. Belgelerde yazana güvenme.

| Uç | Gerçek `limit` tavanı | Belgede | Not |
|---|---|---|---|
| `/artists/{id}/albums` | **10** | 50 | `limit=20` bile `400 Invalid limit` |
| `/search` | **10** | 50 | aynı |
| `/me/tracks`, `/me/playlists`, `/me/top/*`, `/me/following`, `/me/albums` | 50 | 50 | normal |
| `/playlists/{id}/items` | 100 | 100 | çalma listelerinin **yeni** ucu |

| Uç | Durum |
|---|---|
| `/playlists/{id}/tracks` | **403 Forbidden — KAPATILDI, `/items` ile değiştirildi** |
| `/albums?ids=` (toplu) | **403 Forbidden — tamamen kapalı** |
| `/artists?ids=` (toplu) | **403 Forbidden — tamamen kapalı** (2026-08-17 ölçümü) |
| `/artists/{id}/top-tracks` | **403 Forbidden — tamamen kapalı** |
| `/artists/{id}/related-artists` | **403 Forbidden — tamamen kapalı** |
| `/me/player/recently-played` | **403 Insufficient client scope** — `user-read-recently-played` izin listemizde yok |
| `/playlists/{id}` | ✓ çalışıyor (meta her zaman, parçalar izne bağlı) |
| `/playlists/{id}/items` | ✓ **kendi listelerinin hepsinde**, başkalarınınkinin ~%20'sinde |
| `/albums/{id}` (tekil) | ✓ çalışıyor, parçaları inline döner |
| `/artists/{id}` | ✓ çalışıyor **ama gövdesi budandı — aşağıya bak** |
| `/search` | ✓ çalışıyor (limit ≤ 10, limit+offset ≤ 1000) |
| Tüm `/me/*` | ✓ çalışıyor |

#### ⚠️ 2026-08-17: Spotify `genres`, `popularity` ve `followers` alanlarını KALDIRDI

Bu, tablodaki 403'lerden daha sinsi bir kayıp: uçlar `200 OK` dönüyor, alan sessizce yok.

**Sanatçı nesnesinin tamamı artık bu** (`/artists/{id}`, `/me/top/artists`,
`/me/following`, `/search?type=artist` — hepsinde aynı):

```json
{ "external_urls": {...}, "href": "...", "id": "...", "images": [...],
  "name": "Drake", "type": "artist", "uri": "..." }
```

`genres` **yok**, `popularity` **yok**, `followers` **yok**. Toplu `/artists?ids=` de 403,
yani hiçbir yoldan alınamıyor.

**Parça nesnesinde de `popularity` yok.** Dönen alanlar: `album, artists, disc_number,
duration_ms, explicit, external_ids, external_urls, href, id, is_local, is_playable,
name, track_number, type, uri`.

Sonuçları:

1. **Tür bilgisi Spotify'dan alınamıyor.** "Albümünü Yap" modu bu yüzden türü
   iTunes'dan çekiyor (bkz. §14).
2. **`normalizeTrack`'teki `popularity` artık pratikte HER ZAMAN 45'tir.** Alan duruyor
   çünkü `dedupeTracks` ve `scoring.js` okuyor, ama **popülerlik sinyali değil.**
   → `scoring.js`'deki **zorluk çarpanı bu yüzden artık sabit** (§13'te açık iş).
3. `searchArtists()` ve `followedArtists()` içindeki `genres`/`followers` eşlemeleri
   ölü kod; arayüz boş değer geldiğinde zaten hiç göstermiyor.

Hâlâ duran ve güvenilebilecek nesnel sinyaller: `duration_ms`, `explicit`,
`track_number`, `album.total_tracks`, `album.album_type`, `album.release_date`
(+ `release_date_precision`) ve `/me/tracks` satırındaki **`added_at`**.

#### Çalma listesi modeli değişti — 403'ün ASIL sebebi buydu

Spotify listeleri `tracks` modelinden `items` modeline geçirdi ve eskisini kapattı:

```
GET /playlists/{id}/tracks   -> 403 Forbidden   HER liste için, KENDİ listen dahil
GET /playlists/{id}/items    -> 200 OK
```

Şekil de değişti, sessizce:
- Çalma listesi nesnesindeki sayfalayıcı artık `tracks` değil **`items`**
  (`/me/playlists` öğelerinde de öyle → `count` hep 0 sanılıyor, listeler eleniyordu)
- Her satırdaki parça artık `track` değil **`item`** alanında
- `fields` içinde de `items(item(...))` yazılmalı; `items(track(...))` boş `{}` döner

Eski mesaj bu 403'ü "editoryal liste engeli" sanıyordu. Değildi: kullanıcının kendi
listesi de 403 alıyordu. `playlistTracks()` artık `/items` deniyor, olmazsa eskiye düşüyor.

#### Başkasının listesi: %80'i kapalı (çözümü yok)

Ölçüm (45 listede): kullanıcının **kendi 35 listesinin hepsi 200**, başkalarının
10 listesinden yalnızca 2'si 200. Hepsi "herkese açık". Hiçbir parametre kombinasyonu
(`market`/`fields`/`additional_types` yok, `/tracks`, `/followers/contains`) bunu aşmıyor;
meta 200 dönerken parçalar 403. Bu sahibin/Spotify'ın tarafında bir kısıt.
Kullanıcıya doğru olanı söylüyoruz (`errPlaylistForeign`): listeyi kendi hesabına
kopyalarsa çalışır.

#### Hız sınırı EŞZAMANLILIĞA bakıyor, hacme değil

| Desen | Sonuç |
|---|---|
| 200 **ardışık** istek | 24 sn, tek bir 429 yok |
| **4 eşzamanlı**, 100 istek | 2.9 sn, temiz |
| **8 eşzamanlı** | ilk istekten itibaren hepsi 429 (`Retry-After: 6`) |

`MAX_CONCURRENT = 4` bu yüzden. 429 gelince **tüm** istekler duraklatılır
(`pausedUntil`), yoksa paralel çalışanlar duvarı yeniden tetikleyip kilidi uzatıyor.

#### GÜNLÜK KOTA — beklenmez, yedek yola geçilir

Uç başına günlük hak var. Bitince: `429` + `reason: QUOTA_EXCEEDED` +
**`Retry-After: ~83000` (≈23 saat)**. Bunu beklemek uygulamayı dondurur.
`blockEndpoint()` ucu oturum boyunca kapalı işaretler ve **hemen** hata fırlatır;
`artistTracks` da alternatif kaynağa geçer.

Kota, sanatçı modunun tasarımını belirliyor: bir sanatçı kataloğu 60–90 istek tutuyor,
yani günde ~10–15 sanatçı. Bu yüzden **kataloglar localStorage'da 7 gün önbelleklenir**
(`cache:artist:{id}`, en fazla 6 kayıt, LRU). Aynı sanatçıyı ikinci açış SIFIR istek.
Yarım/bozuk katalog **önbelleğe alınmaz** — yoksa kullanıcı bir hafta eksik havuza mahkûm olur.

**Bu, kullanıcının aylardır aldığı 400/403 hatalarının kök nedeniydi.** `artistTracks`
tam olarak yasaklanmış iki şeyi yapıyordu: albümlerde `limit=50` ve toplu `/albums?ids=`.

**Kod tarafındaki karşılığı** (`spotifyApi.js`):
- `STATIC_CAPS` tablosu bu ölçümleri taşıyor.
- `learnedCaps` + `rememberCap()`: `400 Invalid limit` gelince tavanı **çalışma anında öğrenir**
  ve daha küçük limitle tekrar dener. Spotify ileride başka bir ucu kısarsa kendiliğinden uyum sağlar.
- Albümler tek tek `/albums/{id}` ile çekilir (4'lü eşzamanlı), toplu uç hiç çağrılmaz.
- `top-tracks` yedeği kaldırıldı (403).

**Kullanıcı hakkında:** izinlerin 10'u da tam, ürün `premium`, ülke `TR`,
45 çalma listesi (35'i kendisinin), 3098 beğenilen şarkı.

### 2.2 Ölçümü kendin tekrarla — `/api/dev/spotify` köprüsü

`devbridge.js` **yalnızca loopback'te** açılır (`HOST=0.0.0.0` ile yayına alınca kendini
kapatır) ve tarayıcıdaki oturumu `.data/devsession.json`'a aynalar. Böylece Spotify'a
Node'dan istediğin kadar deney yapabilirsin — tarayıcı konsolunda tek tek denemek saatler
alıyordu. Korumalar: loopback adresi + `Origin` kontrolü (başka bir sekme kullanamaz).

```
# 1) Tarayıcıda uygulamayı bir kez aç (jeton aynalanır)
# 2) Ham istek at:
curl "http://127.0.0.1:5173/api/dev/spotify?path=/playlists/ID/items&limit=5"
# 3) Oturum durumu (jetonun kendisi dönmez):
curl "http://127.0.0.1:5173/api/dev/session"
```

**Testler:**

| Komut | Ne yapar | Jeton |
|---|---|---|
| `node test/live-spotify.mjs` | `spotifyApi.js`'in TA KENDİSİNİ Node'da çalıştırır (tarayıcı API'leri shim'li), gerçek Spotify'a karşı: çalma listesi, listelerim, 3 sanatçı, eski ucun hâlâ 403 olduğu | gerekir |
| `node test/artist-cache.mjs` | Sanatçı önbelleği; ağa hiç çıkmaz (çıkarsa test kalır) | gerekmez |

`live-spotify.mjs` bir uç **kota** yüzünden kapalıysa testi KALDI değil **ATLANDI** sayar —
günlük kota bir regresyon değildir.

---

## 3. Dosya haritası

```
musicmyn/
├── server.js              Sıfır bağımlılıklı sunucu. Statik dosyalar + 5 API ucu:
│                          /api/itunes  /api/deezer  /api/audio  /api/leaderboard  /api/score
├── index.html             Kabuk. #art-bg (albüm arkaplanı), #app, #toasts, #modal-root
├── styles/main.css        Tüm tasarım sistemi (tek dosya, ~1000 satır)
├── data/packs/            9 hazır paket, 639 şarkı. index.json + <id>.json
├── .cache/lookup.json     iTunes/Deezer arama önbelleği (sunucu yazar, silinebilir)
├── .data/leaderboard.json Skor tablosu (sunucu yazar)
└── src/
    ├── main.js            Giriş noktası. /callback OAuth dönüşünü yakalar.
    ├── config.js          Ayarlar, varsayılanlar, audibleMs(), WAVE_BARS, RUN_SIZES
    ├── i18n.js            TR/EN metin tablosu. t('key', {vars})
    ├── lib/
    │   ├── text.js        Türkçe normalizasyon (fold), cleanTitle, similarity, fmtDuration
    │   ├── search.js      Arama motoru: buildIndex + search + highlight
    │   ├── dom.js         h() yardımcısı, ICONS, icon()
    │   └── store.js       localStorage sarmalayıcı + hashSeed/rngFrom/shuffle
    ├── sources/
    │   ├── spotifyAuth.js OAuth PKCE (secret yok)
    │   ├── spotifyApi.js  Web API istemcisi + havuz kurucuları + diagnose()
    │   ├── resolver.js    Şarkı → 30sn önizleme eşleştirme (iTunes, sonra Deezer)
    │   ├── genres.js      Sanatçı → tür (iTunes). Spotify türü kaldırdı, bkz. §14
    │   ├── packs.js       Hazır paket yükleyici
    │   └── leaderboard.js Skor gönderme/çekme istemcisi
    ├── audio/
    │   ├── player.js      Motorların önündeki tek arayüz (facade)
    │   ├── previewEngine.js  Web Audio. Örnek-hassas klip + onsetMs() + peaks()
    │   ├── spotifyEngine.js  Web Playback SDK + "ses kapısı"
    │   └── soundcloudEngine.js  Widget API
    ├── game/
    │   ├── game.js        Durum makinesi + Bag (tekrarsız havuz) + run yönetimi
    │   ├── scoring.js     Puanlama (taban + 7 çarpan) + rütbeler
    │   ├── album.js       "Albümünü Yap": round kataloğu, yay planlayıcı, profil (§14)
    │   └── stats.js       Kalıcı istatistikler
    └── ui/
        ├── app.js         Ekran yönlendirici + ctx nesnesi
        ├── home.js        Kaynak seçimi → havuz tarayıcıları → lobi
        ├── play.js        Oyun ekranı, dalga formu, sonuç, run özeti
        ├── album.js       "Albümünü Yap" ekranları: kaynak → tarama → carousel → albüm kartı
        ├── searchBox.js   Tahmin arama kutusu
        ├── panels.js      Ayarlar / İstatistik / Skor tablosu / Teşhis pencereleri
        └── overlay.js     toast(), modal(), confirmDialog()
```

**Hata ayıklama:** Tarayıcı konsolunda `__musicmyn.game` ile o anki tur durumuna bakılabilir
(`app.js` içinde `ctx.startGame` sırasında atanıyor).

---

## 4. İki ses motoru ve neden

| Motor | Nasıl çalar | Gereken | Ne zaman |
|---|---|---|---|
| **spotify** | Web Playback SDK + ses kapısı | Premium | `audioMode=auto/spotify` + Premium + gizli mod kapalı |
| **preview** | iTunes/Deezer 30sn → Web Audio | — | Yedek, misafir modu, gizli mod |
| **soundcloud** | Widget API | — | SoundCloud set bağlantısı |

### "Ses kapısı" (volume gating) — spotifyEngine.js

Akış oynatıcısında `play`/`pause` 100–400ms gecikmeyle etki eder; 100ms'lik klipte bu %300 hata.
Çözüm: parça hedefin **0.9 saniye öncesine sesi kapalı** konumlanır, SDK durum nesnesindeki
`timestamp - position` çiftinden çalmanın gerçek saati hesaplanır, ses tam istenen anda açılıp
tam istenen süre sonra kapatılır. Ses açma/kapama yerel bir gain işlemi olduğu için anlıktır.

> **Tuzak:** SDK'nın `position` alanı yalnızca durum değişiminde güncellenir. "Çalma başladı"
> sinyali olarak `position` artışını KULLANMA — `paused:false` kullan. (Bir kez bu hatayı
> yapıp 2.5 saniyelik emniyet zaman aşımına düşmüştüm.)

### Önizleme motoru — previewEngine.js

Ses tamamen indirilip `AudioBuffer`'a çözülür, `AudioBufferSourceNode.start(when, offset, duration)`
ile kesilir. Bu **örnek hassasiyetinde** çalışır — ölçüldü, her süre ±0.5ms içinde.

Ses `/api/audio` proxy'si üzerinden çekilir çünkü `decodeAudioData` için CORS gerekir.

---

## 5. Bulunan ve düzeltilen hatalar (TEKRAR ETME)

Bunların hepsi gerçek, test edilerek bulunmuş hatalar. Kodu değiştirirken bozmamaya dikkat et.

### 5.1 `store.get(key, undefined)` tuzağı — resolver.js
JavaScript'te `f(x, undefined)` **varsayılan parametreyi tetikler**. `store.get`'in varsayılanı
`null` olduğu için "önbellekte yok" ile "önbellekte başarısız kayıt var" ayrımı çöküyordu ve
**hiçbir şarkı çalmıyordu.** Çözüm: `MISSING` sembolü.

### 5.2 `stop()` bekleyen Promise'i terk ediyordu — üç ses motorunda birden
`stop()`, çalan klibin Promise'ini çözmeden `onended`'i siliyor ve zamanlayıcıyı temizliyordu.
Skip/tahmin `player.stop()` çağırdığı için `await` sonsuza asılı kalıyor, `playing` bayrağı
`true` takılıyor, **çal butonu ölüyordu.** Çözüm: her motorda idempotent `_settle()`.

> **Kural: bir motora yeni bir "durdurma" yolu eklersen `_settle()` çağırmayı unutma.**

### 5.3 Enter, sonuç ekranını atlıyordu — play.js
Kazandıran tahmini Enter ile göndermek, olay yukarı kabarıp "sonraki şarkı" kısayolunu da
tetikliyordu. Çözüm: `document.activeElement` yerine `e.target` kontrolü + 400ms koruma.

### 5.4 `h('div', 0)` sayıyı yutuyordu — dom.js
`props &&` kontrolü `0` falsy olduğu için sayıyı props sanıyordu. İstatistiklerde "Seri" boş
görünüyordu. Çözüm: `isProps` tip kontrolü.

### 5.5 Havuz bitiş ekranı gelmiyordu — game.js
`nextRound()` boş torbada `null` dönüyordu ama `this.round`'u temizlemiyordu, arayüz önceki
şarkının sonuç ekranında takılı kalıyordu. Çözüm: `this.round = null`.

### 5.6 `market=from_token` ölü — spotifyApi.js
Spotify bunu artık `400 Invalid market code` ile reddediyor. Profildeki gerçek ISO ülke kodu
(`/me` → `country`) gönderiliyor, bilinmiyorsa parametre hiç gönderilmiyor.

### 5.7 Dalga formu oyunu sızdırıyordu — play.js
Çubuk yükseklikleri parça kimliğinden türüyordu → her şarkının sabit görsel **parmak izi**
vardı, oyuncu duymadan tanıyabilirdi. Şimdi iki katmanlı: alt katman her şarkıda aynı nötr
yer tutucu, üst katman gerçek ses zarfı ama **yalnızca duyulan kadarı kırpılmış.**

### 5.8 `loadBoard()` bozuk dosyayı sessizce yutuyordu — server.js
Boş `catch` skor tablosunu fark edilmeden sıfırlıyordu. Şimdi `.corrupt` olarak yedekleyip
konsola yazıyor. BOM'lu JSON dosyaları da temizleniyor (`readJson`).

### 5.9 Bulanık arama fazla gevşekti — search.js
`zzz`, `xkcd` gibi anlamsız sorgular 8 sonuç döndürüyordu; ayrıca harf-maskesi ön elemesi
eksikti (en kötü durum 41ms). Çözüm: en az 3 harflik **bitişik** blok şartı + yayılım sınırı
+ `popcount` maskesi. En kötü durum **1.6ms**.

### 5.10 Play gecikmesi
Koşulsuz `await unlock()`, `await stopAudio()` ve 30ms zamanlama payı birikiyordu.
Şimdi: tıklama → ses planlaması **~1ms**. (Fade de 10ms→4ms.)

---

## 6. Ayarlanmış sabitler ve neden (DEĞİŞTİRMEDEN ÖNCE OKU)

| Yer | Değer | Neden |
|---|---|---|
| `config.js` `audibleMs()` | ≤100ms olan aşamalar **2×** çalar | Ekranda "0.1s" yazar ama 0.2sn duyulur. Kullanıcı isteği: 0.1sn kulakla hiçbir şey vermiyordu. |
| `previewEngine._schedule` | `t0 = currentTime + 0.004` | 30ms belirgin gecikme hissi veriyordu. 4ms, 128 örneklik render bloğunun (~2.7ms) hemen üstü. |
| `previewEngine._schedule` | fade `min(0.004, dur/6)` | 10ms fade, 100ms klipte sesin %20'siydi. |
| `previewEngine.onsetMs` | eşik `max(peak*0.0012, 0.0004)` | ~−58 dB göreli / −68 dBFS mutlak. **Önce 0.003/0.001 idi ve gövdesi yüksek sesli bir parçanın kısık intro tıkını kaçırıp 2sn ileri atlıyordu.** Dither (~−80dB) tetiklemiyor. |
| `previewEngine.onsetMs` | blok 0.5ms, 2 ardışık sıcak blok, 8ms geri | Örnek örnek bakmak işe yaramaz (dalga sıfırı keser); tepe zarfı gerekir. 8ms geri = atak transiyenti kesilmesin. |
| `spotifyEngine` `LEAD_MS` | 900 | Sessiz hazırlık payı. Kısaltırsan zaman referansı yakalanamayabilir. |
| `resolver.js` eşik | `matchScore >= 0.78` | Altında yanlış şarkı geçiyor, üstünde "Remastered/feat." farklarıyla gelen doğru eşleşmeler kaybediliyor. |
| `search.js` | `minRun = min(3, len)`, `span ≤ len*2+6` | Bu ikisi olmadan anlamsız sorgular sonuç döndürüyor. |
| `play.js` `wavePos` | `(t/max)^0.45` | Doğrusal eksende 0.1s ile 0.5s solda birbirine yapışık iki çizgi olur. |

---

## 7. Tasarım sistemi (styles/main.css)

**Yön: "editoryal enstrüman".** Bu bir dinleme testi; arayüz iyi yapılmış bir ses cihazı gibi
durmalı. İşi tipografi ve boşluk yapar; renk dekorasyon değil **sinyaldir.**

- **Nötr gri rampa** (mavi/mor tonu YOK) + **tek vurgu rengi** `--acc: #FF5A1F`, yalnızca
  sesle ilgili öğelerde: dalga formunun duyulan kısmı, tarama çizgisi, çalma durumu.
- **YASAK:** gradyan, renkli parıltı gölgesi, yüzen orb, emoji, hover'da `translateY`.
- 4px ızgara (`--sp1..8`), üç yarıçap (`--r1/r2/r3`), yedi basamaklı tip ölçeği (`--t1..t8`).
  **Yarım piksel font boyutu yazma** — o "ölçek" değil "gözüme iyi gelene kadar ittim" demektir.
- Bölüm aralığı tek değerden: `.screen > * + * { margin-top: var(--gap-section) }` (24px),
  istisnalar açıkça yazılı (`.label + *` → 0).
- Kontrast WCAG AA: `--fg-2` ≈ 9.0:1, `--fg-3` ≈ 5.6:1. **Düşürme.**
- Tek meşru hover `transform`'u: `.card:hover .chev { translateX(2px) }`.

Bu sistem **iki eleştiri turundan** geçti.

**1. tur** — ilk sürüm (mor→pembe gradyan, orb'lar, emoji, gradyanlı logo) yıkıldı.
Sekiz kusur: WCAG altı kontrast (3.25:1), dalga formu parmak izi sızıntısı, ritimsiz
boşluklar (32/24/15/12), ters hiyerarşi, iki rakip ilerleme dili, 202px boş satır,
16 farklı font boyutu, `margin-top:-1px` kart hack'i.

**2. tur** — ilk turdan *sonra* eklenen ve hiç denetlenmemiş yüzeyler (puan kartı,
run skoru, skor tablosu, rütbe kartı, teşhis paneli, hata ekranları, göz düğmesi,
dalga formu) bağımsız gözle ölçüldü. Bulunan ve düzeltilen altı kusur:

| # | Kusur | Düzeltme |
|---|---|---|
| 1 | **Dokunma hedefleri standardın altında** — `.iconbtn` 34px, `.eyebtn` **20px**, `.toggle` 23px, `.seg button` 32px. WCAG 2.5.5 / HIG / Material asgarisi 44px. | Görsel boyut korunarak `::after` ile 44px tıklama alanı. Tüm ekranlar denetlendi. |
| 2 | **Üst bar iki satıra kırılıyordu** (göz düğmesinin yarattığı regresyon), satır başında yalnız "·" kalıyordu | `flex-wrap: nowrap` + taşma kontrolü |
| 3 | **Puan kartı iki sütuna zorlanmıştı** (269+269px, 5 satır → sağ alt boş). `Taban 1.200` ile `Çabukluk ×1.23` yan yana — farklı birimler aynı görsel sırada | Tek sütun 300px, makbuz mantığı: taban → çarpanlar → çizgi → toplam |
| 4 | **`×0.95` kırmızıydı** — oysa "5 kez dinledin" bir ceza değil bilgi; semantik renk yanlış kullanılmıştı | Çarpanlar semantik renk taşımıyor; yalnızca >1 olanlar hafifçe öne çıkıyor |
| 5 | **Vurgu rengi her yere yayılmıştı** (rütbe çubuğu, dağılım çubukları, toggle, skor tablosu) — "yalnızca sesle ilgili öğelerde" kuralı kendi kendine çiğnenmişti | Turuncu **ses + puan** için ayrıldı; gerisi nötr. Denetim: sayfada kalan tek kullanım `pill.accent` |
| 6 | Ses kaydırıcısının rayı **3px** — tutulamıyordu | Görünür ray 3px, kontrol 28px |

> **Kural:** yeni bir yüzey eklerken bu iki turun bulgularını tekrar etme. Özellikle:
> dokunma alanı ≥44px, semantik renk yalnızca gerçek durum için, vurgu rengi ses/puan dışına çıkmasın.

---

## 8. Puanlama

`scoring.js`. Taban aşamadan gelir (`1200 × 0.58^n` → 1200/696/404/234/136), üstüne yedi
çarpan biner: çabukluk, isabet, tekrar dinleme, zorluk (popülerlik), klip modu, merdiven, seri.
Her çarpan sonuç ekranında tek tek gösterilir.

Doğrulanmış ölçek: ideal 0.1s = 2243, aynı şarkı 5. aşamada = 252, teorik en iyi = 6408, bilememe = 0.
Run ikramiyeleri: kusursuz +%20, hepsi ilk denemede +%30, dayanıklılık (10+) +%15'e kadar.
Rütbeler: Dinleyici → Meraklı → Koleksiyoner → Plakçı → Küratör → Maestro → Efsane.

---

## 9. Skor tablosu

Sunucu tarafı, `.data/leaderboard.json`.

**Kimlik doğrulaması:** istemci erişim jetonunu `/api/score`'a gönderir, sunucu onunla
Spotify'a `/me` sorar, gerçek kullanıcı kimliğini ve adını alır ve **jetonu saklamaz** —
diske yalnızca `uid + görünen ad + run sonucu` yazılır. Sahte jetonla gönderim 401 alır (test edildi).

Kapsamlar: `all` / `week` / `today`. Her kullanıcının o penceredeki **en iyi** run'ı sayılır.
Hız sınırı: kullanıcı başına 3 saniyede bir. Kayıt sınırı: son 20.000.

---

## 9.5 Geliştirme köprüsü — `devbridge.js`

**Bu araç 403/400 sorununu çözen şeydi.** Tarayıcıdaki Spotify oturumunu sunucuya aynalar,
böylece Node tarafından aynı jetonla istediğin kadar ham deney yapabilirsin.

```
GET /api/dev/session                          → oturum durumu (jeton ASLA dönmez)
POST /api/dev/session                         → tarayıcı oturumu aynalar (spotifyAuth.js otomatik yapar)
GET /api/dev/spotify?path=/artists/ID/albums&limit=10   → ham Spotify çağrısı, tam gövdeyi döner
```

Güvenlik: yalnızca loopback'te açık, `HOST=0.0.0.0` ile başlatılırsa **hiç açılmaz**,
Origin kontrolü var, jetonun kendisini asla döndürmez. Oturum `.data/devsession.json`.

**Kullanımı:**
```js
const r = await fetch('/api/dev/spotify?path=' + encodeURIComponent('/artists/ID/albums?limit=20'));
console.log(await r.json());   // { status, ms, body: {...} }
```

> ⚠️ **TUZAK:** `spotifyAuth.getToken()` her çağrıda oturumu köprüye aynalar. Mock harness
> kurup `localStorage`'a sahte jeton yazarsan **köprüdeki gerçek oturumun üzerine yazılır.**
> Mock testinden önce `window.fetch`'i patch'lerken `/api/dev/session` POST'unu da engelle,
> ya da testten sonra kullanıcıdan yeniden bağlanmasını iste. (Bir kez bu hatayı yaptım.)

---

## 10. AÇIK KONULAR ⚠️

### 10.1 ~~Kullanıcı hâlâ 403 alıyor~~ → **ÇÖZÜLDÜ ve CANLI DOĞRULANDI (2026-08-09)**

İki ayrı kök neden vardı, ikisi de §2.1'de ölçümüyle duruyor:

1. **Çalma listeleri:** `/playlists/{id}/tracks` Spotify tarafından kapatılmış (403),
   yerine `/items` gelmiş; sayfalayıcı `tracks`→`items`, satır alanı `track`→`item`.
   Ayrıca `/me/playlists` artık sayaç döndürmediği için `count>0` filtresi **tüm
   listeleri eliyordu**.
2. **Sanatçı:** `/artists/{id}/albums` limit tavanı 10 (belgede 50), toplu `/albums?ids=`
   ve `top-tracks` 403. Üstüne `/search` kısa sayfada erken kesiliyordu → sanatçı başına
   2 şarkı.

**Gerçek tarayıcıda, gerçek hesapla doğrulandı:**

| Senaryo | Önce | Sonra |
|---|---|---|
| "late night drive" (kendi listesi) | 403 | **62/62 şarkı** |
| Çalma listelerim ekranı | boş | **44 liste, sayaçlar doğru** |
| Başkasının listesi, 153 parça | 403 | **148 şarkı** (100+ sayfalama) |
| Beğenilen Şarkılar | — | **2867 şarkı** (58 sayfa) |
| Drake (sanatçı) | 2 şarkı | **306 şarkı** |
| Tarkan / Daft Punk | 5 / 2 | **210 / 199** |
| Oyun başlatma | — | dalga formu + tahmin kutusu, hatasız |

**Kalan bilinen sınır (çözümsüz, kod hatası değil):** başkasının listelerinin ~%80'i
Spotify tarafından uygulamalara kapalı — bkz. §2.1. Kullanıcıya doğru mesaj gösteriliyor.

### 10.2 Eski açık konular

**Editoryal listeler (`37i9dQZ...`) hâlâ ve kalıcı olarak kapalı.** Bu bir hata değil,
Spotify tarafında engel — "This Is …", Discover Weekly, Daily Mix, Radyo, Bugünün En İyileri.
Çözümü yok. Kod artık bu kimlikleri denemeden tanıyıp "Sanatçı moduna git" diyor.

Diğer savunmalar yerinde duruyor:
- **Teşhis aracı** (Ayarlar → Bağlantıyı test et) — `sp.diagnose()`
- **Arama tabanlı yedek** — albüm yolu az sonuç verirse `/search?q=artist:"Ad"` devreye girer
- **403 ayrımı** — editoryal (çözümsüz) vs izin sorunu (yeniden bağlan) ayrı mesajlar

### 10.3 Doğrulanamayanlar

- **Gerçek Spotify Premium çalma yolu.** Client ID olmadan çalıştırılamıyor. Kod okuyarak
  bir mantık hatası düzeltildi (§4 tuzak notu) ama canlı test edilmedi.
- **Gerçek skor gönderimi.** Geçerli jeton gerekiyor. Sunucunun sahteyi reddettiği ve
  tohumlanmış veriyle sıralama/pencereleme/tekilleştirme doğrulandı.
- **Animasyonların akıcılığı.** Gömülü tarayıcı paneli gizliyken kare üretmiyor, dolayısıyla
  CSS geçişleri ilerlemiyor. `getComputedStyle` başlangıç değerinde donuyor — **bu beni bir
  kez yanılttı, çalışan CSS'i bozuk sandım.** Animasyonlu bir şeyi doğrulayacaksan
  `transition:none` verip son durumu ölç.

---

## 11. Test tarifleri (tarayıcı konsolunda çalıştır)

Aşağıdakiler gerçekten kullandığım testler. `mcp__Claude_Browser__javascript_tool` ile çalıştırılabilir.

### Onset (sessizlik atlama) doğrulaması
```js
const M=await import('/src/audio/previewEngine.js');
const eng=new M.PreviewEngine(); await eng.init();
const SR=44100, mk=(fn,sec=6)=>{const b=eng.ctx.createBuffer(1,SR*sec,SR),d=b.getChannelData(0);
  for(let i=0;i<d.length;i++)d[i]=fn(i/SR); return b;};
eng.buffer=mk(t=> t<0.5?0:0.8*Math.sin(2*Math.PI*440*t)); eng._peakCache=undefined; eng._peakCacheBuf=null;
console.log(eng.onsetMs(0));   // ~491.9 bekleniyor
```
Beklenen 9 senaryo: 500ms sessizlik→491.9 · kısık fade-in→392.6 · yüksek parçada −56dB intro
tıkı→791.7 · baştan sesli→0 · tamamen sessiz→0 · ortadan ara→2591.6 · dither→991.7 ·
120ms sessizlik→111.7 · yaylı fade→393.6

### Klip süresi hassasiyeti (OfflineAudioContext)
`_schedule` ile aynı zarfı çevrimdışı render edip duyulabilir süreyi ölç. Beklenen: her süre ±0.5ms.

### Spotify mock harness
```js
if(!window.__realFetch) window.__realFetch=window.fetch.bind(window);
const rf=window.__realFetch, J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{'Content-Type':'application/json'}});
window.fetch=async(i,init)=>{
  const u=typeof i==='string'?i:(i instanceof URL?i.href:(i&&i.url)||'');
  if(!/api\.spotify\.com/.test(u)) return rf(i,init);
  // ... senaryo
};
// SONUNDA: window.fetch=rf;
```
> **Tuzak:** `spotifyApi.js` `fetch`'e **URL nesnesi** geçiyor, string değil. Mock'ta
> `i instanceof URL ? i.href : ...` kontrolünü unutma, yoksa mock hiç devreye girmez.

### Hızlı tıklama stres testi
20–60 rastgele tıklama (cal/atla/sonraki), 25–90ms aralıklarla. Sonra çal butonunun hâlâ
çalıştığını doğrula. Bu, §5.2 hatasını yakalayan testtir.

### Test verisini temizleme
```js
Object.keys(localStorage).filter(k=>/musicmyn:(stats|bag|dead|lastPool)/.test(k)).forEach(k=>localStorage.removeItem(k));
```

---

## 12. Sık yapılan hatalar / ortam notları

- **PowerShell 5.1 `Set-Content -Encoding utf8` BOM ekler** → `JSON.parse` patlar.
  `[System.IO.File]::WriteAllText($path,$json,(New-Object System.Text.UTF8Encoding $false))` kullan.
- Arka plan `node server.js` görevi oturumlar arasında ölüyor; yeniden başlatmak gerekiyor.
- Redirect URI birebir `http://127.0.0.1:5173/callback` olmalı. Spotify `localhost` kabul etmiyor.
- Client ID gizli değil, PKCE akışı kullanılıyor, secret yok. localStorage'da duruyor.
- Ses %100 üstü (%300'e kadar) **yalnızca önizleme motorunda** çalışır. Spotify SDK 0–1 ile
  sınırlı ve sesi DRM korumalı olduğu için Web Audio'ya alınamıyor.
- Gizli mod (`privateMode`) SDK cihazını **hiç yaratmaz** — Spotify'da görünmemenin tek yolu bu.

---

## 13. Yapılabilecekler (öncelik sırasıyla)

1. ~~10.1'i kapat~~ — **bitti**, bkz. §10.1. (2026-08-09 test yükü `/search` ve
   `/artists/{id}/albums` günlük kotalarını tüketti; 2026-08-10'dan sonra
   `node test/live-spotify.mjs` sanatçı testlerini de gerçekten koşturur.)
2. Spotify Premium çalma yolunu gerçek kimlik bilgisiyle uçtan uca doğrula.
3. Skor tablosunu gerçek jetonla test et.
4. Hazır paketlere daha fazla şarkı / yeni paketler (`data/packs/`, format: `[["Başlık","Sanatçı"],...]`,
   `index.json`'daki `count` alanını güncellemeyi unutma).
5. Mobil dokunma hedefleri gözden geçirilmedi (44px kuralı).
6. Klavye erişilebilirliği kısmen var (`:focus-visible` halkaları), tam denetim yapılmadı.
7. **`scoring.js` zorluk çarpanı artık ölü** — Spotify `popularity`'yi kaldırdı (§2.1),
   değer her şarkıda sabit 45 geliyor. Ya çarpan kaldırılmalı ya da popülerliğin yerine
   başka bir zorluk sinyali konmalı. Bu, "Albümünü Yap" işiyle birlikte **ölçülerek**
   bulundu, tahmin değil.

---

## 14. "Albümünü Yap" modu

10 roundluk **küratörlük** modu (tahmin oyunu DEĞİL). Her round bir konu başlığı verir,
kullanıcının kendi Spotify havuzundan o başlığa uyan 5 aday yatay bir **carousel**'de
adları/sanatçıları/kapaklarıyla açık gelir, kullanıcı birini seçer. 10 round = 10 parçalık
albüm + kapak mozaiği + karakter profili. Çıktı uygulama içinde kalır (Spotify'a liste
yazmaz — yeni izin ve yeniden yetkilendirme gerektirmemesi için bilinçli karar).

Giriş: ana ekranda **Albüm stüdyosu** bölümü. `ctx.go('album')` → `ui/album.js`.

### 14.1 Tür bilgisi Spotify'dan GELMİYOR — iTunes'dan geliyor

Modun tür roundları (Rap, R&B, Tür harmanı) tür ister; Spotify `genres`'i kaldırdı (§2.1).
Çözüm: sunucudaki yeni **`/api/genre?artist=Ad`** ucu → iTunes `entity=musicArtist` →
`primaryGenreName`. Kalıcı olarak `.cache/lookup.json`'a yazılır (`ag:` önekiyle).

**Sanatçı bazlı, şarkı bazlı değil** — ölçüldü, hem daha isabetli hem daha az istek:

| Sorgu | Şarkı aramasıyla | Sanatçı aramasıyla |
|---|---|---|
| Travis Scott – SICKO MODE | Dubstep ✗ (karaoke/remix eşleşti) | Hip-Hop/Rap ✓ |
| Ezhel – Geceler | R&B/Soul ✗ | Hip-Hop/Rap ✓ |

Ayrıca sanatçı başına tek istek: 500 şarkılık havuz ~180 sanatçı eder.

**Deezer denendi ve REDDEDİLDİ:** sanatçı başına 3 istek (arama → top → albüm) ve daha
isabetsiz (Tarkan → "Arap müziği", Ezhel → "Reggae"). Yanlış tür, yanlış şarkıyı Rap
rounduna koyar. iTunes tek kaynak.

### 14.2 ⚠️ iTunes KISITLIYOR: 403 + boş gövde

Yoğun kullanımdan sonra iTunes `403` ve **boş gövde** döner, `Retry-After` yok.
Bu, "böyle bir sanatçı yok" DEĞİL "bizi kıstılar" demektir ve **ikisini karıştırmak
felakettir**: istemci 90 isteği boşa harcar ve kullanıcının tüm türlerini boş işaretler.

Savunmalar:
- `/api/genre` 403/429'da `throttled: true` döner ve **asla önbelleklemez**.
- `genres.js` `THROTTLED` sembolü döner, onbelleğe **hiç yazmaz** (yoksa bir kötü dakika
  kütüphaneyi aylarca tursuz bırakır).
- `indexGenres` üst üste 4 kısıtlama görünce **taramayı keser** (canlı doğrulandı: 90 istek
  yerine 1.6 saniyede kesildi) ve `throttled: true` döner; arayüz kullanıcıya söyler.
- `MAX_SCAN_ARTISTS = 90`. Önbellek kalıcı olduğu için kapsama **oturumlar arası birikir**:
  ikinci albüm 90 YENİ sanatçı tarar.

### 14.3 Roundlar hangi sinyallere dayanıyor

`popularity` ve `genres` gittiği için roundlar yalnızca §2.1'de "hâlâ duran" diye sayılan
alanlara dayanıyor. Roundlar **iki cinse ayrılmış ve bu ayrım bilinçli:**

- **Süzgeçli round** — gerçek bir sinyale dayanır: Açılış (`trackNo===1`), Kapanış
  (`trackNo===albumTracks`), Ara nefes (süre ≤165sn), Konuk (`artists.length≥2`),
  Zaman kapsülü (yıl < medyan−6), Yeni kan (`added_at` < 150 gün), Derin kesit
  (albüm ortası, `albumType==='album'`), tür roundları, Tür harmanı (albümde olmayan tür).
- **Açık round** — süzgeç YOK, yalnızca kullanıcıya sorulan küratöryel bir soru: Zirve,
  En sakin an, Gece sürüşü, Hep birlikte, Sana ait. Uygulama hangi şarkının "sakin"
  olduğunu **bilmiyor ve bildiğini iddia etmiyor** (Audio Features Kasım 2024'te kapandı).
  Uydurma bir enerji puanı hesaplamak yerine dürüstçe soruyor.

Aday seçimi: uygun olanlar puanlanır → en iyi 42 alınır → **içinden tohumlanmış rastgele 5**.
Böylece adaylar hem konuya uygun hem de her seferinde farklı. "Başka 5 tane" tohumu ilerletir.

### 14.4 Round yayı kütüphaneye UYARLI — ve bu test edildi

`ARC` sabiti 10 yuvanın tercih zincirini tutar. Tür yuvaları kullanıcının **en büyük
türlerinden** doldurulur (rap dinleyene Rap roundu). Bir başlık için yeterli aday yoksa
yuva zincirdeki sonrakine düşer.

**1. ve 10. yuva YAPISAL:** aday azlığı Açılış/Kapanış başlığını düşürmez, süzgeç
genişletilir ama başlık kalır — yoksa "albüm dizmek" hissi bozulur.

Sentetik 6 uç senaryoda (tek türlü / tür verisi hiç yok / hepsi aynı yıl+single / 40 birbirinin
aynı şarkı / tam 40 şarkı sınırı / zengin) × 5 tohumla doğrulandı:
**her zaman 10 round, hiç boş round yok, hiç tekrar eden parça yok, Açılış ve Kapanış her
zaman yerinde.**

> **Bu testi silme.** İlk sürümde zincirler sığdı ve tek türlü havuzda **4**, tür verisi
> olmayan havuzda **6** round "Serbest"e düşüyordu — modun vaat ettiği albüm yayını
> kayboluyordu. Zincirleri kısaltırsan o hata geri gelir.

### 14.5 Tasarım

Yeni renk/yarıçap **getirilmedi**; aynı nötr rampa ve `--sp/--r/--t` ölçekleri.
Vurgu rengi (turuncu) bu ekranlarda **yalnızca çalan kartın çal düğmesinde** —
§7'deki "vurgu = ses/puan" kuralı korundu (ölçüldü: round ekranında hiçbir şey çalmazken
sayfada turuncu YOK). Albüm sırtı, round sayacı ve profil kartları nötr.
Tüm dokunma hedefleri ≥44px; "Albüme al" düğmesi `.btn`in 42px'i yerine **tam 44px**.

### 14.6 Kalıcılık

- `album:history` — en fazla 24 albüm, parçalar ince kopya (gösterilecek alanlar + round bilgisi)
- `album:draft` — yarım albüm; sayfa yenilenince kaldığı yerden devam eder (canlı doğrulandı:
  3 seçim korundu, Round 4/10'dan devam, **871ms** çünkü tür önbelleği sıcak)
- `cache:artistGenres` — TEK anahtarda harita (600 sanatçı = 600 anahtar olmasın diye),
  en fazla 3000 kayıt, 6 ay TTL. Ölçüldü: 72 sanatçı ≈ 4KB.

---

## 15. 2026-12-15 — "Şarkının başından" düzeltmesi + Render güncellemesi

**Sorun (kullanıcı):** "Şarkının başından" modu çalışmıyor, canlı site eski sürüm gibi.

**Kök nedenler:**
1. **Spotify motoru** (`src/audio/spotifyEngine.js` `playClip`): `startMs = 0` iken hazırlık
   payı (LEAD_MS) koyacak yer yok; ses kapalı `resume()` → ilk durum nesnesi gelene kadar
   parça 100–400 ms sessizce çalıyor, `delay` negatif çıkıp kapı geç açılıyordu. 0.1 sn
   klipte şarkının başı hiç duyulmuyordu. **Düzeltme:** `base === 0 && startMs === 0`
   ise sesi `resume()`'dan ÖNCE aç (`preOpen`), kapanışı `epoch0 + durMs`'e göre zamanla.
   ⚠️ Gerçek Premium hesabıyla CANLI DOĞRULANMADI (kullanıcının girişi gerekir).
2. **Önizleme motoru**: iTunes/Deezer önizlemeleri şarkının ortasından kesilmiş; gerçek
   başlangıç sesi elde yok (çözümsüz, Spotify kısıtı). **Düzeltme:** oyun başına bir kez
   `startNeedsFull` uyarısı (`src/ui/play.js` onRound). Yerelde doğrulandı.
3. **Canlı site eskiydi**: 9 Ağustos commit'inden sonraki her şey (Albümünü Yap, tür
   uçları `/api/genre`) commit'lenmemişti. Hepsi commit'lenip `main`'e push edildi.

# 🎧 Musicmyn

Songless / Heardle tarzı müzik tahmin oyunu — ama **kendi Spotify hesabınla, sınırsız**.

Şarkının önce **0.1 saniyesi** çalar. Bilemezsen atlarsın ve süre uzar:

```
0.1s  →  0.5s  →  1s  →  3s  →  5s  →  açıklama
```

> Not: İlk aşamada ekranda "0.1s" yazar ama ses **0.2 saniye** çalar — 0.1 saniye
> kulakla neredeyse hiçbir şey vermiyordu. Kural `src/config.js` içindeki
> `audibleMs()` fonksiyonunda: 100 ms ve altı aşamalar iki katına çıkar.

---

## Hızlı başlangıç

Node.js 18+ gerekiyor (sende v24 kurulu). Hiçbir paket kurmana gerek yok — sıfır bağımlılık.

```bash
cd C:\Users\Casper\projects\musicmyn && node server.js
```

Sonra tarayıcıda aç: **http://127.0.0.1:5173**

Giriş yapmadan **Hazır paketler** ile hemen oynayabilirsin (639 şarkı, 9 paket).

---

## Spotify'ı bağlamak

Spotify'a bağlanınca kendi **Beğenilen Şarkılar**'ın, **çalma listelerin**, **en çok dinlediklerin**
ve istediğin sanatçının **tüm diskografisi** oyun havuzu olur.

Spotify, üçüncü parti uygulamaların kendi Client ID'siyle çalışmasını istiyor. Bir kereliğine:

1. https://developer.spotify.com/dashboard adresine gir, Spotify hesabınla giriş yap.
2. **Create app** de. Doldur:
   - **App name:** `Musicmyn` (herhangi bir şey olabilir)
   - **Redirect URI:** aşağıdakini **birebir** yapıştır ve **Add**'e bas:
     ```
     http://127.0.0.1:5173/callback
     ```
     > `localhost` yazma — Spotify artık sadece `127.0.0.1` kabul ediyor.
   - **Which API/SDKs are you planning to use?** → **Web API** ve **Web Playback SDK** ikisini de işaretle.
3. Kaydet, sonra **Settings** → **Client ID**'yi kopyala.
4. Oyunda sağ üstteki ⚙ **Ayarlar** → **Spotify Client ID** alanına yapıştır → **Spotify ile bağlan**.

Client ID gizli bir bilgi değil (secret'a hiç ihtiyaç yok — PKCE akışı kullanılıyor)
ve sadece senin tarayıcında saklanıyor; hiçbir yere gönderilmiyor.

### Premium notu

**Spotify Premium** varsa Web Playback SDK devreye girer: tüm katalog, gerçek şarkı,
milisaniye hassasiyetinde klip. Premium yoksa oyun otomatik olarak önizleme motoruna
düşer — şarkı listelerin yine Spotify'dan gelir, ses iTunes/Deezer'ın 30 saniyelik
önizlemelerinden eşleştirilir. Her iki durumda da sınırsız oynarsın.

---

## Neden bir "önizleme motoru" var?

Spotify, Kasım 2024'te yeni uygulamalar için `preview_url` alanını (30 sn'lik mp3 bağlantısı)
kapattı; ayrıca Öneriler, Audio Features/Analysis ve editoryal çalma listesi uçlarını da.
Yani "şarkının mp3'ünü çek ve çal" yolu artık yok.

Musicmyn bunu iki motorla çözüyor:

| Motor | Nasıl çalıyor | Gereken |
|---|---|---|
| **Spotify** | Web Playback SDK + ses kapısı (volume gating) | Premium |
| **Önizleme** | iTunes/Deezer 30 sn önizlemesi → Web Audio ile örnek-hassas kesim | — |
| **SoundCloud** | Resmî Widget API (anahtar gerektirmez) | Herkese açık set bağlantısı |

### Sessizlik atlama

Birçok şarkının başında 200–800 ms sessizlik ya da çok kısık bir fade-in var; 0.1 saniyelik
klip oraya denk gelirse hiçbir şey duyulmuyor. Oyun, hesapladığı başlangıç noktasından
itibaren sinyali 0.5 ms'lik bloklara bölüp **tepe zarfına** bakarak ilk sesin çıktığı anı
buluyor ve klibi oraya kaydırıyor — boşlukta zaman harcanmıyor.

Eşik iki kaynağın büyüğü: parçanın kendi tepe değerinin ~58 dB altı, ya da mutlak −68 dBFS.
Bu, gövdesi yüksek sesli bir parçanın çok kısık intro tıkını bile yakalarken dijital
sessizliği ve dither gürültüsünü (~−80 dBFS) elemiş oluyor. Bulunan noktadan 8 ms geri
gidiliyor ki atak transiyenti kesilmesin. Dokuz sentetik senaryoda doğrulandı.

> Yalnızca önizleme motorunda mümkün — Spotify SDK sesi DRM korumalı olduğu için ham
> örneklere erişilemiyor.

### Dalga formu

Oyun ekranının merkezindeki dalga formu iki katmanlı: alt katman her şarkıda **aynı** nötr
yer tutucu, üst katman ise o şarkının **gerçek ses zarfı** — ama yalnızca duyduğun kadarı
açığa çıkacak şekilde kırpılmış. Böylece her şarkının kendi görselleştirmesi var ama henüz
duymadığın kısmın şekli sızmıyor. (Erken bir sürümde çubuk yükseklikleri parça kimliğinden
türüyordu; bu her şarkıya sabit bir görsel parmak izi veriyordu ve oyunu bozuyordu.)

**Ses kapısı nedir?** Bir akış oynatıcısında `play`/`pause` komutları 100–400 ms gecikmeyle
etki eder — 0.1 saniyelik klipte bu %300 hata demek. Bunun yerine parça, hedef noktanın
0.9 saniye öncesine **sesi kapalı** olarak konumlandırılır; SDK'nın durum nesnesindeki
`timestamp - position` çiftinden çalmanın gerçek saati hesaplanır ve ses tam istenen anda
açılıp tam istenen süre sonra kapatılır. Ses açma/kapama yerel bir işlem olduğu için anlıktır.

Önizleme motorunda ses tamamen indirilip `AudioBuffer`'a çözülür ve
`AudioBufferSourceNode.start(when, offset, duration)` ile kesilir — bu **örnek hassasiyetinde**
çalışır. Ölçüldü: hedeflenen her süre **±0.5 ms** içinde.

---

## Kaynaklar

| Kaynak | Açıklama |
|---|---|
| ❤️ **Sana Özel** | **%70** tüm zamanların en çok dinlediklerin + **%30** en sevdiğin 3 sanatçının tüm kataloğundan rastgele. Sanatçı seçimi tohumlanmış, yani havuz her açılışta aynı kalır ve "tekrar yok" ilerlemesi bozulmaz. |
| 🎤 **Spotify hesabım** | Beğenilen şarkılar, çalma listelerin, en çok dinlediklerin, kayıtlı albümler |
| 📦 **Hazır paketler** | Girişsiz. Türkçe pop/rap/rock, 90'lar, 2000/2010/2020'ler, rock klasikleri, hip-hop |
| 🎙 **Sanatçı** | Bir sanatçı ara → tüm albüm ve single'larından oluşan havuz. Seçmeden önce **Feature'lar** anahtarı: kapalıyken yalnızca ana sanatçısı o olan parçalar, açıkken başkalarının yayınlarında konuk olduğu şarkılar da girer. Albüm uçları engellenirse otomatik olarak arama ucuna (`artist:"Ad"`) düşer — hiçbir izin gerektirmeyen ayrı bir yol. |
| 🔗 **Çalma listesi linki** | Herkese açık bir Spotify çalma listesi bağlantısı yapıştır |
| ☁ **SoundCloud** | Herkese açık bir "set" bağlantısı yapıştır |

> Spotify'ın **editoryal** listeleri (Bugünün En İyileri, Discover Weekly vb.) API'den kapatıldı.
> Kullanıcı yapımı listeler sorunsuz çalışır.

---

## Arama kutusu

- Sadece **o anki havuzdaki** şarkıları arar. Oyunda çıkma ihtimali olmayan bir şarkı asla önerilmez.
- İlk harften itibaren öneri gösterir, kelimeyi bitirmeni beklemez.
- **Türkçe duyarlı:** `simarik` → *Şımarık*, `ISTANBUL` → *İstanbul*, `gulums` → *Gülümse*
- **Yazım hatası toleranslı:** `bodrm` → *Bodrum*, `duduu` → *Dudu*
- **Sırasız çoklu kelime:** `tarkan k` → *Kış Güneşi*, *Kuzu Kuzu*; `murat b janti` → *Janti*
- **Albüm adı:** `the wall` → o albümdeki tüm şarkılar. Eşleşme albümden geldiyse
  öneride "albümden · The Wall" rozeti çıkar, böylece şarkının neden listelendiği belli olur.
- **Baş harfler:** `br` → *Bohemian Rhapsody*
- Anlamsız sorgular (`zzz`, `xkcd`) hiçbir şey döndürmez — rastgele "bulanık" gürültü yok.
- 4.000 şarkılık havuzda tuş başına **ortalama 0.4 ms**, en kötü **1.6 ms**.

Klavye: `↑` `↓` gez · `Enter` seç · `Enter` (tekrar) gönder · `Esc` kapat · `Boşluk` klibi çal

---

## Puanlama

Puan "ne kadar az duyarak bildin"i ölçer. Taban aşamadan gelir, üstüne çarpanlar biner —
her çarpan sonuç ekranında tek tek gösterilir:

| Bileşen | Etki |
|---|---|
| **Taban** | Her aşamada ~%42 düşer: 1200 → 696 → 404 → 234 → 136 |
| **Çabukluk** | Aşamayı duyduktan sonra ne kadar hızlı karar verdin (anında +%25, 12 sn+ bonus yok) |
| **İsabet** | Her yanlış tahmin −%7 (taban %70) |
| **Tekrar dinleme** | İlk çalış bedava, sonrakiler −%4.5 (taban %82) |
| **Zorluk** | Az bilinen şarkı daha değerli (popülerlik 0 → ×1.4) |
| **Klip modu** | Şarkının başından ×1.15, rastgele ×1.08, nakarat ×1.0 |
| **Merdiven** | İlk klip ne kadar kısaysa o kadar değerli (0.1s → ×1.33, 1s → ×0.70) |
| **Seri** | Üst üste bilmek ×1.08 birikir, ×2.0'da doyar |

Run sonunda ikramiyeler: **kusursuz run** (+%20), **hepsi ilk denemede** (+%30),
**dayanıklılık** (10+ şarkı, +%15'e kadar).

Toplam puana göre rütbe: Dinleyici → Meraklı → Koleksiyoner → Plakçı → Küratör → Maestro → Efsane.

## Skor tablosu

Siteyi yayına alırsan (`HOST=0.0.0.0 node server.js`) herkes kendi **Spotify görünen adıyla**
tabloya girer. Tüm zamanlar / bu hafta / bugün sekmeleri var, her kullanıcının o penceredeki
**en iyi** run'ı sayılır.

**Kimlik doğrulaması nasıl:** istemci erişim jetonunu sunucuya gönderir, sunucu onunla
Spotify'a `/me` sorar, gerçek kullanıcı kimliğini ve adını alır ve **jetonu saklamaz** —
diske yalnızca `id + görünen ad + run sonucu` yazılır. Böylece kimse başkasının adıyla
skor gönderemez. Ayarlardan tamamen kapatılabilir.

Veriler `.data/leaderboard.json` içinde. Dosya bozulursa sunucu sessizce sıfırlamaz;
`.corrupt` uzantısıyla yanına saklar ve konsola yazar.

## Run ve özet

Oyuna başlamadan önce **kaç şarkı** oynayacağını seçersin: `10` · `30` · `Hepsi`.
Bu bir *run*. Run bitince özet ekranı gelir:

| Metrik | Ne demek |
|---|---|
| **Toplam süre** | Run'ın başından sonuna geçen gerçek süre (duvar saati) |
| **Dinleme** | Her şarkıyı kaçıncı saniyede bildiğinin toplamı. 5 şarkıyı 0.1s'de bildiysen → 0.5s. Bilemediğin şarkılar için son aşama süresi sayılır. |
| **Bilinen** | Kaç şarkıyı bildin / kaç şarkı oynandı |
| **Başarı** | Yüzde |

Altında ayrıca "Gerçekte çalınan ses" yazar — tekrar tekrar dinlemeler dahil kulağına
giden toplam ses. Bunun altında da her şarkının tek tek sonucu listelenir.

"Yeni run" havuzdan kaldığın yerden devam eder; aynı şarkı tekrar çıkmaz.

Havuz ilerlemesi (`41 / 70 şarkı tamamlandı`) üst barda **varsayılan olarak gizli** —
göz simgesine basınca açılıyor. Oyun öncesi lobide **Havuzu sıfırla** düğmesi her zaman
duruyor; bastığında hem çıkmış şarkılar hem de "çalınamadı" diye elenmiş şarkılar geri gelir.

## Oyun kuralları

- Her havuzdaki her şarkı, **havuz bitene kadar** yalnızca bir kez çıkar. İlerleme kaydedilir.
- Yanlış tahmin veya atlama bir sonraki süreye geçirir; son aşamadan sonra şarkı açıklanır.
- Aynı şarkının farklı kaydını (remaster, farklı albüm) seçmek de **doğru** sayılır.
- Klip başlangıcı oyun öncesi seçilir:
  - **Şarkının başından** — Songless ile birebir, en zor mod
  - **Nakarat bölgesinden** — şarkının %32'sinden, önerilen
  - **Rastgele nokta** — her şarkı için sabit-rastgele bir an

Ayarlar'dan süre merdivenini de değiştirebilirsin (`musicmyn`, `kolay`, `heardle`, `imkansiz`).

---

## Dosya düzeni

```
musicmyn/
├── server.js              sıfır bağımlılıklı sunucu + iTunes/Deezer/ses proxy'si
├── index.html
├── styles/main.css
├── data/packs/            hazır şarkı paketleri (JSON)
└── src/
    ├── main.js            giriş noktası, OAuth dönüşü
    ├── config.js          ayarlar ve varsayılanlar
    ├── i18n.js            TR/EN metinler
    ├── lib/               text (Türkçe normalizasyon), search, dom, store
    ├── sources/           spotifyAuth (PKCE), spotifyApi, resolver, packs
    ├── audio/             previewEngine, spotifyEngine, soundcloudEngine, player
    ├── game/              game (durum makinesi + torba), stats
    └── ui/                app, home, play, searchBox, panels, overlay
```

Derleme adımı yok, paket yok, node_modules yok. Dosyaları düzenle, sayfayı yenile.

---

## Sorun giderme

> **Spotify tarafında bir şey çalışmıyorsa ilk iş:** Ayarlar → **Bağlantıyı test et**.
> Her Spotify ucunu tek tek dener ve hangisinin hangi HTTP koduyla düştüğünü, gereken izni
> yanına yazarak gösterir. Tahmin etmek yerine ölçer.


| Belirti | Çözüm |
|---|---|
| `INVALID_CLIENT: Invalid redirect URI` | Panele eklediğin URI birebir `http://127.0.0.1:5173/callback` olmalı. Sondaki `/callback` ve port önemli. |
| Bağlandım ama ses gelmiyor | Premium değilsen normal — önizleme motoruna düşer. Ayarlar'da hangi motorun aktif olduğunu görebilirsin. |
| "Bu şarkı çalınamadı, atlanıyor" | Hiçbir kaynakta önizleme bulunamamış (genelde çok niş şarkılar). Şarkı havuzdan çıkarılır. |
| Türkçe şarkılar eşleşmiyor | Ayarlar → **Önizleme mağazası** = `TR` yap. |
| Ses %100'ün üstüne çıkmıyor | Ayarlardaki %300'e kadar yükseltme yalnızca **önizleme motorunda** çalışır; Spotify SDK'sı 0–100 ile sınırlı ve sesi DRM korumalı olduğu için Web Audio'ya alınamıyor. Yükseltilmiş sesin sert kırpılmaması için çıkışa yumuşak bir limitleyici konuldu. |
| Çalma listelerim yüklenmiyor | Ekranda Spotify'ın tam hata metni ve bir **Tekrar dene** düğmesi çıkar. Not: eskiden `market=from_token` gönderiliyordu, Spotify bunu artık `400 Invalid market code` ile reddediyor — artık profildeki gerçek ülke kodu (`TR`) gönderiliyor. |
| `400 Invalid limit` | **Çözüldü.** Kök neden: Spotify bu uygulama için `/artists/{id}/albums` ve `/search` uçlarında `limit` tavanını **10**'a indirmiş (belgelerde hâlâ 50 yazıyor; `limit=20` bile reddediliyor). Kod artık doğru tavanları gönderiyor, ayrıca reddedilirse tavanı **çalışma anında öğrenip** daha küçük limitle tekrar deniyor. |
| `403` sanatçı modunda | **Çözüldü.** Kök neden: toplu `/albums?ids=` ve `/artists/{id}/top-tracks` uçları bu uygulamada tamamen kapalı. Albümler artık tek tek `/albums/{id}` ile çekiliyor (o uç çalışıyor), `top-tracks` yedeği kaldırıldı. |
| `403` çalma listesinde | Neredeyse kesinlikle **Spotify'ın kendi ürettiği bir liste** (Discover Weekly, Daily Mix, Radyo, Bugünün En İyileri). Kasım 2024'ten beri uygulamalara kapalılar. Ekranda bunu açıkça yazan bir hata sayfası + tam uç adresi + "Tekrar dene" çıkıyor. Kendi listelerin ve başka kullanıcıların herkese açık listeleri çalışır. |
| Spotify'da ne çaldığım görünüyor | Ayarlar → **Gizli mod**. Web Playback SDK bir Spotify Connect cihazı yaratır ve çaldığı parça diğer cihazlarında görünür; bunu engellemenin tek yolu cihazı hiç yaratmamak. Gizli modda şarkı listeleri yine Spotify'dan gelir, ses önizleme motorundan çalar. |
| Farklı port istiyorum | `PORT=8080 node server.js` — sonra Spotify panelindeki redirect URI'yi de güncelle. |
| Her şey bozuldu | Ayarlar → **Önbelleği temizle**. Ya da tarayıcı konsolunda: `localStorage.clear()` |

Hata ayıklama: tarayıcı konsolunda `__musicmyn.game` ile o anki tur durumuna bakabilirsin.

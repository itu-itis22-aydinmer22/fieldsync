# FieldSync nasıl çalışır?

Bu belge kodu ilk kez okuyanlar içindir. Kısa İngilizce özet [README](../README.md) dosyasındadır.

## Sorun

Otelde çalışan bir teknisyen bodrumda, asansörde veya kazan dairesinde internetsiz kalır. Yaptığı işi yine de kaydedebilmeli, kayıtlar kaybolmamalı ve sunucuya iki kez gitmemelidir.

## Bir işlemin yolculuğu

Ada internetsizken bir göreve not yazıyor:

1. **Telefona kaydedilir.** `store.ts` içindeki `editNote`, notu "gönderilecekler" tablosuna (`outbox`) yazar. Ada "kaydedildi" bilgisini ancak veri diske yazıldıktan sonra görür.
2. **Ekran güncellenir.** Sunucudan gelen son veri değiştirilmez. `overlay` fonksiyonu, bekleyen işlemleri bu verinin üstüne uygular. Sunucu işlemi kabul etmezse geri alınacak bir şey olmaz.
3. **Bağlantı gelir.** `engine.ts` önce fotoğrafları, sonra işlemleri sırayla gönderir, en son başkalarının değişikliklerini alır.
4. **Sunucu işler.** `sync.ts` içindeki `applyOnce`, değişikliği ve işlemin kimliğini aynı veritabanı işleminde kaydeder.
5. **Telefon sonucu yazar.** `settle` işlemi listeden siler, yeni veriyi ve varsa çakışmayı kaydeder. Bunların hepsi ya birlikte olur ya hiç olmaz.

## Zor durumlar

**Aynı istek iki kez gelirse?** Her işlemin telefonda üretilen bir kimliği vardır. Sunucu bu kimliği daha önce gördüyse değişikliği tekrarlamaz, ilk sonucu döndürür.

**Sunucu işledi ama yanıt kaybolduysa?** Telefon işlemi yeniden gönderir. Yukarıdaki kural sayesinde zararı olmaz.

**Uygulama yarıda kapanırsa?** Bütün adımlar tekrar edilebilir. Açılışta senkronizasyon yeniden çalışır, ayrı bir kurtarma koduna gerek yoktur.

**İki kişi aynı notu değiştirirse?** Her not, yazarın gördüğü sürüm numarasını taşır. Numara eskiyse iki metin de saklanır ve seçim kullanıcıya bırakılır. Bir görevi ise ilk alan kişi alır.

**Bir değişiklik gözden kaçabilir mi?** Telefon "şu numaradan sonrakileri ver" diye sorar. Normal bir sayaçta küçük numaralı bir değişiklik geç kaydedilip atlanabilir. Burada sayaç satırı işlem bitene kadar kilitlidir, bu yüzden numaralar kayıt sırasıyla görünür. Bedeli: aynı oteldeki yazma işlemleri sırayla yapılır.

**Token yenileme yanıtı kaybolursa?** Telefonda eski token kalır. Sunucu, yerine verilen token kullanılana kadar eskisini kabul eder. Sonrasında eski token kullanılırsa çalınmış sayılır ve oturum kapatılır. Ayrıntılar [tehdit modelinde](threat-model.md).

## Testler nasıl çalışır?

- `chaos.ts`: üç telefonu gerçek API ve PostgreSQL ile çalıştırır. İstekleri kaybeder, geciktirir, iki kez gönderir ve uygulamayı rastgele anlarda kapatır. Sonunda telefonlarla sunucuyu karşılaştırır.
- `mutations.mjs`: koda bilerek yedi hata koyar ve testlerin yedisini de yakaladığını doğrular.
- `server.test.ts`: oturum, yetki ve çakışma kurallarını tek tek sınar. Bir test, yazma sırasında süreci `SIGKILL` ile kapatır.

Senkronizasyon kodu testlerde telefonda değil, Node üzerinde çalışır.

## Kodu okuma sırası

1. `packages/sync-core/src/types.ts`
2. `packages/sync-core/src/store.ts`
3. `packages/sync-core/src/engine.ts`
4. `apps/server/src/sync.ts`
5. `apps/server/test/chaos.ts`

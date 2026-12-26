// StoreKit 2 的最小 C ABI 封装。
//
// Rust 侧在阻塞线程上等待信号量，把 async API 变成同步调用；
// 购买面板由系统呈现，不需要本进程的主线程阻塞在调用里。
//
// 返回码约定（与 src/lib.rs 保持一致）：
//   is_unlocked: 1 = 已购；0 = 未购；-1 = 查询失败
//   purchase:    0 = 购买成功；1 = 用户取消；2 = 等待批准；-1 = 失败

import Foundation
import StoreKit

private func copyError(
    _ message: String,
    _ buffer: UnsafeMutablePointer<CChar>?,
    _ length: Int32
) {
    guard let buffer, length > 0 else { return }
    let bytes = Array(message.utf8.prefix(Int(length) - 1))
    for (index, byte) in bytes.enumerated() {
        buffer[index] = CChar(bitPattern: byte)
    }
    buffer[bytes.count] = 0
}

private func entitlementIsActive(_ productID: String) async -> Bool {
    for await result in Transaction.currentEntitlements {
        if case .verified(let transaction) = result,
           transaction.productID == productID,
           transaction.revocationDate == nil {
            return true
        }
    }
    return false
}

@_cdecl("rt_mas_is_unlocked")
public func rt_mas_is_unlocked(
    _ productID: UnsafePointer<CChar>?,
    _ errorBuffer: UnsafeMutablePointer<CChar>?,
    _ errorLength: Int32
) -> Int32 {
    guard let productID else {
        copyError("missing product id", errorBuffer, errorLength)
        return -1
    }
    guard #available(macOS 12.0, *) else {
        copyError("StoreKit 2 requires macOS 12 or later", errorBuffer, errorLength)
        return -1
    }
    let id = String(cString: productID)
    let semaphore = DispatchSemaphore(value: 0)
    var result: Int32 = -1
    Task.detached {
        result = await entitlementIsActive(id) ? 1 : 0
        semaphore.signal()
    }
    semaphore.wait()
    return result
}

@_cdecl("rt_mas_purchase")
public func rt_mas_purchase(
    _ productID: UnsafePointer<CChar>?,
    _ errorBuffer: UnsafeMutablePointer<CChar>?,
    _ errorLength: Int32
) -> Int32 {
    guard let productID else {
        copyError("missing product id", errorBuffer, errorLength)
        return -1
    }
    guard #available(macOS 12.0, *) else {
        copyError("StoreKit 2 requires macOS 12 or later", errorBuffer, errorLength)
        return -1
    }
    let id = String(cString: productID)
    let semaphore = DispatchSemaphore(value: 0)
    var result: Int32 = -1
    var message = ""
    Task.detached {
        do {
            guard let product = try await Product.products(for: [id]).first else {
                message = "product not found in App Store Connect: \(id)"
                result = -1
                semaphore.signal()
                return
            }
            switch try await product.purchase() {
            case .success(let verification):
                switch verification {
                case .verified(let transaction):
                    await transaction.finish()
                    result = 0
                case .unverified:
                    message = "purchase could not be verified"
                    result = -1
                }
            case .userCancelled:
                result = 1
            case .pending:
                result = 2
            @unknown default:
                message = "unknown purchase result"
                result = -1
            }
        } catch {
            message = String(describing: error)
            result = -1
        }
        semaphore.signal()
    }
    semaphore.wait()
    if result < 0 {
        copyError(message.isEmpty ? "purchase failed" : message, errorBuffer, errorLength)
    }
    return result
}

@_cdecl("rt_mas_restore")
public func rt_mas_restore(
    _ errorBuffer: UnsafeMutablePointer<CChar>?,
    _ errorLength: Int32
) -> Int32 {
    guard #available(macOS 12.0, *) else {
        copyError("StoreKit 2 requires macOS 12 or later", errorBuffer, errorLength)
        return -1
    }
    let semaphore = DispatchSemaphore(value: 0)
    var result: Int32 = -1
    var message = ""
    Task.detached {
        do {
            try await AppStore.sync()
            result = 0
        } catch {
            message = String(describing: error)
            result = -1
        }
        semaphore.signal()
    }
    semaphore.wait()
    if result < 0 {
        copyError(message.isEmpty ? "restore failed" : message, errorBuffer, errorLength)
    }
    return result
}

@_cdecl("rt_mas_request_review")
public func rt_mas_request_review() -> Int32 {
    guard #available(macOS 12.0, *) else { return -1 }
    DispatchQueue.main.async {
        SKStoreReviewController.requestReview()
    }
    return 0
}
